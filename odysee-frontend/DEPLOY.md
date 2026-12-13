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

For a private node, start `HB_CONFIG=config.json rebar3 device local` from
the repository root. Once the node is live, evaluate this in its Erlang shell.

```erlang
file:script("scripts/publish-homepage.script").
```

This uses a fresh in-memory publisher and the node's configured store. Other
nodes need access to that store or to the two published items. The node needs
the Odysee source stores or a peer that serves those paths.

For permanent publication, the operator runs the following in the frontend
directory. A dry run signs with a temporary wallet and prints temporary IDs.
Use only the IDs printed by the confirmed upload for the public build.

```sh
node build/arweave-manifest.mjs --homepage --dry-run
node build/arweave-manifest.mjs --homepage --wallet <jwk-file> --confirm-upload
```

## Build

Use the pair from the same publication. Reuse it for UI-only releases.

```sh
export HOMEPAGE_SCRIPT_ID=<script-id>
export HOMEPAGE_PLAN_ID=<plan-id>
pnpm run build:manifest
```

Output goes to `web/dist/public/`. The build needs no live search index.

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
Through a gateway (`https://arweave.net/<ManifestID>/`) the bundle needs the
`hyperbeam-node` meta set before publishing.

## Tests

```sh
pnpm run test:static-manifest
```
