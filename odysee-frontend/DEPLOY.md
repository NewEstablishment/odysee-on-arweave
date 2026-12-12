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

1. `<meta name="hyperbeam-node" content="…">` in `index.html`. Set it at build
   time with `HYPERBEAM_MANIFEST_NODE=https://node.example`, or edit the built
   `web/dist/public/index.html` before publishing. No rebuild is needed.
2. The serving origin, when the page is served under `/<ManifestID>/`. This is
   the default and is right when a node serves its own frontend.
3. The build-time `HYPERBEAM_BASE_URL`, then `ODYSEE_HYPERBEAM_NODE_API`.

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

The bundler meters each signer. `up.arweave.net` gives a signer an allowance
of 60,282,000 units that recharges at 16,745 a second (`simple-pay-default`
and `simple-pay-recharge` in its `/~meta@1.0/info`), and an upload costs about
4 units a byte: about 15 MB an hour. With the allowance spent it answers 402.
The publisher then waits for the recharge, retrying the item every 30 seconds
for up to `--wait-for-funds` minutes (default 60) before it gives up.

Open the result at `<node>/<ManifestID>/` on a node that serves Arweave data.
Through a gateway (`https://arweave.net/<ManifestID>/`) the bundle needs the
`hyperbeam-node` meta set before publishing.

## Tests

```sh
pnpm run test:static-manifest
```
