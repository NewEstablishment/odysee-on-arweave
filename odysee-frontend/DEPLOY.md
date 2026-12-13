# Deploying the frontend

The frontend is a static bundle. It deploys on its own, to a HyperBEAM node or
to Arweave, as an Arweave path manifest. `HYPERBEAM-STATIC.md` explains how the
bundle works under a manifest.

## Publish the homepage inputs

Run `pnpm install` in this directory first. The editorial plan is the
compressed JSON in `homepage/`. To regenerate it from an editorial checkout
at `custom/homepages/v2/index.cjs`, run `node ../scripts/build_homepage_plan.mjs`.
The publisher signs the decompressed JSON and then signs the Lua with the
plan ID as a tag. Keep the two printed IDs together.

`scripts/candidate.sh` and the beta UI stage store the inputs and set the
build variables automatically. For a manually started private node, run
`HB_CONFIG=config.json rebar3 device local` from the repository root.
Once the node is live, evaluate this in its Erlang shell.

```erlang
file:script("scripts/publish-homepage.script").
```

This uses a fresh in-memory publisher and the node's configured store. Other
nodes need access to that store or to the two published items. The node needs
the Odysee source stores or a peer that serves those paths.

For permanent publication, the operator runs the following in the frontend
directory. With a wallet, both a dry run and a confirmed upload check the
signer's indexed items through the same paced client as the static files.
The publisher keeps items whose tags match and whose bytes download
identically. It resolves the plan first, so a changed plan ID requires a
new program item even when the Lua bytes match. Without a wallet, a dry
run signs both locally with a temporary key. Use only the IDs printed by
the confirmed upload for the public build.

```sh
node build/arweave-manifest.mjs --homepage --dry-run
node build/arweave-manifest.mjs --homepage --wallet <jwk-file> --confirm-upload
```

## Build

Use the pair from the same publication. Reuse it for UI-only releases.

```sh
export HOMEPAGE_SCRIPT_ID='<script-id>'
export HOMEPAGE_PLAN_ID='<plan-id>'
pnpm run build:manifest
```

Output goes to `web/dist/public/`. The build needs no live search index.

## Which node the bundle talks to

The origin that served the page, whatever its path: under `/<ManifestID>/`,
or at the origin root, where a node serves the bundle under a name
(`https://odysee.<node>/`). Nothing built into the page names another: no tag
in `index.html` and no build variable points a page at a node, so one bundle
runs on any node that serves it and depends on no other.

`HYPERBEAM_BASE_URL` and `ODYSEE_HYPERBEAM_NODE_API` name the node the
publisher posts to and the node that `pnpm run dev` and
`pnpm run dev:web-server` forward to: in development the page also talks to
its own origin, and the server passes device paths and writes on to that
node. Neither value is compiled into any build. `build:manifest` fails if
one of them is in an emitted file or if `index.html` has a `hyperbeam-node`
meta.

The address a page is opened with may name another node for that tab:

```text
https://<serving origin>/<ManifestID>/?hb-node=https://<node origin>
```

The value must be an http(s) origin. The tab keeps it in `sessionStorage`, so
it survives navigation and a reload and no other tab inherits it;
`?hb-node=/` returns the tab to its serving origin. Nothing else a visitor or
a link supplies changes the node.

A node on another origin serves reads, playback and writes signed by a
browser wallet. Those requests carry no cookie, and a stock node answers
them and their preflights with `access-control-allow-origin: *`. The Gateway
Wallet works only on the node's own origin: it is a cookie, a browser
rejects `access-control-allow-origin: *` for a request that carries
credentials, and the cookie is `SameSite=Strict`.

Use HTTPS or loopback for Web Crypto. The browser reads the signing address
from `~meta@1.0/info` on the node and checks its signature, the hashpath,
the requested hour and language, the pinned inputs and the response bytes.
A static gateway alone cannot supply those computations.

## What a manifest build leaves out

Built with `HYPERBEAM_STATIC_MANIFEST=true`, the bundle carries none of
odysee.com's own integrations: no Sentry DSN, Stripe keys, Firebase project or
push client, Google Analytics loader or OneTrust loader. It also has no source
maps and no legacy-browser fallback bundle. Ordinary builds keep all of them.

## Publish to a HyperBEAM node

```sh
node build/static-manifest.mjs --node http://127.0.0.1:10000
```

The publisher requests one temporary client wallet from that node and
posts each file as a multipart subject of `message@1.0/commit`. The last
write stores the path manifest. The publisher prints its ID. Open
`<node>/<ManifestID>/`. `pnpm run publish:manifest` builds first.

## Publish to Arweave

Each file becomes a signed ANS-104 data item with its `Content-Type` tag, then
the path manifest is signed over their IDs. Files the static app never loads
are left out: source maps (kept with `--include-source-maps`),
`index-web.html`, `index-electron.html`, `sw.js`, `img/tray/` and `cast/`.
`--exclude <regex>` leaves out more.

```sh
# Signs what an upload would send and prints item sizes. Uploads nothing.
node build/arweave-manifest.mjs --dry-run
node build/arweave-manifest.mjs --wallet <jwk file> --dry-run

# Uploads. Permanent.
node build/arweave-manifest.mjs --wallet <jwk file> --confirm-upload
```

There is no default wallet: an upload without `--wallet` is refused, and
nothing is uploaded without `--confirm-upload`. A dry run without `--wallet`
signs with a throwaway key. The wallet only signs; it needs no funds.

Every run uploads only what is missing. Item IDs differ on every signing, so
the publisher first asks the bundler's index (`/graphql`) for the items the
wallet already has there, in an Arweave block yet or not. A file keeps one of
them when the content type matches and the bytes, downloaded from the
bundler, are identical. A file that has changed, or whose item cannot be
downloaded, is signed and uploaded, and a new path manifest after them. A run
that stopped part-way is picked up the same way: the next run keeps its
items. A dry run with `--wallet` makes the same comparison. A bundler with no
index (`/graphql` answers 404) is sent every file.

Before the first upload the publisher prints its plan: how many files are
unchanged, how many it uploads, and their bytes. After the last it prints
what it uploaded, how long it waited, and the manifest ID.

The bundler is a HyperBEAM node: each item is posted to its
`~bundler@1.0/tx`, largest first. The default is `https://up.arweave.net`;
`--bundler <node origin>` names another. The node serves the items at
`<node>/<ManifestID>/` at once, and 30 seconds later sends them to Arweave in
a transaction signed and paid for by its own key. Against a throwaway node
whose key holds nothing, this rehearses the exact Arweave form of the bundle:
Arweave rejects the transaction.

The bundler charges each signer's uploads against an allowance.
`up.arweave.net` gives a signer 60,282,000 units, recharged at 16,745 a second
(`simple-pay-default` and `simple-pay-recharge` in its `/~meta@1.0/info`), and
an upload cost about 4 units a byte when measured: about 15 MB an hour. Check
before uploading:

```sh
node build/arweave-manifest.mjs --wallet <jwk file> --balance
```

With the allowance spent the bundler answers 402. The publisher waits five
minutes for it to refill and goes on. The bundler runs an upload before it
charges for it, so it may hold an item it answered 402 for, and charge the
allowance below zero: after the wait the publisher reads the item back by its
ID, and posts it again only if the bundler does not serve it. It does the
same after a dropped connection or a server error. An item is signed once and
posted six times at most.

`up.arweave.net`, and the gateway it redirects a download to, allow a client
300 requests a minute and answer 429 beyond. The publisher starts at most
four requests a second, 240 a minute, downloads and redirects included. On a
429 it waits as the `Retry-After` header says (seconds or a date), or 1, 2,
4, up to 60 seconds when there is none, and sends the same request again.

A run waits 60 minutes in all, at most. A wait that would pass that stops
the run: it posts no manifest and lists the items it uploaded. Run it again
to go on from there.

Open the result at `<node>/<ManifestID>/` on a node that serves Arweave data.
The page talks to that node. Through a gateway
(`https://arweave.net/<ManifestID>/`) it has no node until the address names
one: `?hb-node=<node origin>`.

## Tests

```sh
pnpm run test:static-manifest
```

The Arweave publisher's tests upload nothing. The 429s, 402s and dropped
connections they need come from a stand-in bundler they start on
`127.0.0.1:19283`.
