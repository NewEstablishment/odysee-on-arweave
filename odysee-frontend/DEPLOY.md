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

The origin that served the page, whatever its path: under `/<ManifestID>/`,
or at the origin root, where a node serves the bundle under a name
(`https://odysee.<node>/`). Nothing built into the page names another: no tag
in `index.html` and no build variable points a page at a node, so one bundle
runs on any node that serves it and depends on no other.

`HYPERBEAM_BASE_URL` and `ODYSEE_HYPERBEAM_NODE_API` name the node the
homepage is materialized from and the node that `pnpm run dev` and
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

A node on another origin serves reads only. Signing up, uploading, commenting
and every other write use the node's identity cookie, and a stock node does
not take them from a page it did not serve: it answers every request with
`access-control-allow-origin: *`, which a browser rejects for a request that
carries credentials; its cookie is `SameSite=Strict`; and its auth hook
answers `403 Request is not from the node's origin.`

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
# Signs everything and prints item sizes. Uploads nothing.
node build/arweave-manifest.mjs --dry-run

# Uploads. Permanent.
node build/arweave-manifest.mjs --wallet <jwk file> --confirm-upload
```

There is no default wallet: an upload without `--wallet` is refused, and
nothing is uploaded without `--confirm-upload`. A dry run without `--wallet`
signs with a throwaway key. The wallet only signs; it needs no funds. Item
IDs differ on every signing, and a run that fails part-way is not resumed:
the next run signs and uploads everything again under new IDs.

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

Upload only when the allowance covers what the run uploads. With it spent the
bundler answers 402 and the run stops, leaving the items already uploaded
permanent and named by no manifest. The bundler still takes the item it
answers 402 for, and charges the allowance below zero, so the publisher does
not retry one.

`--reuse` makes a publish incremental, and is the way to publish after the
first time:

```sh
node build/arweave-manifest.mjs --wallet <jwk file> --reuse --dry-run
node build/arweave-manifest.mjs --wallet <jwk file> --reuse --confirm-upload
```

The publisher asks the bundler's index (`/graphql`) for the wallet's items
that are in an Arweave block. A file keeps one of them when the content type
matches and the bytes, read back from the bundler, are identical. Only the
other files are uploaded, under a new manifest. This also picks up the items
an interrupted run left behind.

Open the result at `<node>/<ManifestID>/` on a node that serves Arweave data.
The page talks to that node. Served by something that is not a node, it has
no node.

## Tests

```sh
pnpm run test:static-manifest
```
