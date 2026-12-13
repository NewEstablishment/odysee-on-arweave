# Deploying the frontend

The frontend is a static bundle. It deploys on its own, to a HyperBEAM node or
to Arweave, as an Arweave path manifest. `HYPERBEAM-STATIC.md` explains how the
bundle works under a manifest.

## Build

```sh
pnpm install          # once; also installs web/, which the build needs
pnpm run build:manifest
```

Output: `web/dist/public/`. `build:manifest` first materializes the homepage
from the node at `HYPERBEAM_BASE_URL` and fails if that node has no search
corpus. To build without one, run the bundler step alone:

```sh
NODE_ENV=production CUSTOM_HOMEPAGE=true HOMEPAGE_LOCAL_CONTENT=true \
  HYPERBEAM_STATIC_MANIFEST=true pnpm exec vp build
```

## Which node the bundle talks to

Resolved once at page load, first match wins:

1. `<meta name="hyperbeam-node" content="…">` in `index.html`, empty by
   default. Set it at build time with
   `HYPERBEAM_MANIFEST_NODE=https://node.example`, or edit the built
   `web/dist/public/index.html` before publishing. No rebuild is needed.
2. The origin that served the page, whatever its path: under
   `/<ManifestID>/`, or at the origin root, where a node serves the bundle
   under a name (`https://odysee.<node>/`). This is the default, so one
   bundle runs on any node that serves it.

No node address is built into the bundle. `HYPERBEAM_BASE_URL` and
`ODYSEE_HYPERBEAM_NODE_API` name the node the homepage is materialized from,
and the node of the dev server and of an ordinary build. `build:manifest`
fails if either value reaches an emitted script.

Nothing a visitor or a link supplies changes the node.

A node on another origin serves reads only. Signing up, uploading, commenting
and every other write use the node's identity cookie, which the browser sends
only to the serving origin.

## What a manifest build leaves out

Built with `HYPERBEAM_STATIC_MANIFEST=true`, the bundle carries none of
odysee.com's own integrations: no Sentry DSN, Stripe keys, Firebase project or
push client, Google Analytics loader or OneTrust loader. It also has no source
maps and no legacy-browser fallback bundle. Ordinary builds keep all of them.

## Publish to a HyperBEAM node

```sh
node build/static-manifest.mjs --node http://127.0.0.1:10000
```

Each file is posted to the node's `//id?committers=all&%21` route, where the
node's `auth-hook@1.0` signs it with a hosted wallet (the publisher holds no
key); the path manifest is posted last. Prints the manifest ID. Open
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
Through a gateway (`https://arweave.net/<ManifestID>/`) the bundle needs the
`hyperbeam-node` meta set before publishing.

## Tests

```sh
pnpm run test:static-manifest
```

The Arweave publisher's tests upload nothing. The 429s, 402s and dropped
connections they need come from a stand-in bundler they start on
`127.0.0.1:19283`.
