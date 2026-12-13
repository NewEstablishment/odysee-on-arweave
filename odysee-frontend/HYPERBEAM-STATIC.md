# Serving the Odysee frontend as a static SPA from a HyperBEAM node

The production build in `web/dist/public/` is a fully static SPA that can be
served from an arbitrary, build-time-unknown subpath — specifically from a
HyperBEAM node via the Arweave path-manifest device at:

```
GET /<ManifestID>              -> manifest index.html
GET /<ManifestID>/<asset-path> -> manifest asset
```

where `<ManifestID>` is a 43-character base64url transaction ID. The manifest
device falls back to `index.html` only for a SINGLE missing path segment under
the manifest; a multi-segment missing path 404s (the fallback replaces the
first missing segment, then the remaining segments fail to resolve against the
index.html message), as does a missing file inside an existing manifest
folder. So every asset request must hit a real manifest path, and deep links
cannot rely on path-based SPA fallback.

A node also serves the manifest under a name, at the origin root:
`https://<name>.<node>/` is `index.html` and `/<asset-path>` an asset, with
the same single-segment fallback. A static-manifest build
(`HYPERBEAM_STATIC_MANIFEST=true`) behaves there as it does under
`/<ManifestID>/`.

Under a name the node resolves the first part of every path inside the
manifest, so `/<ID>` and `/<ID>/<key>` answer with `index.html` (or 404), not
with the message. A device path is not resolved that way. The app therefore
reads a message by ID as `/~cache@1.0/read?read=<ID>`, a key of it as
`/~cache@1.0/read?read=<ID>/<key>`, and an upload's bytes as
`/~cache@1.0/read/body?read=<ID>`, or `/data` for a wallet-signed item
(`hyperbeamStoreReadPath` in `ui/util/hyperbeam.ts`), which answer the same
under both forms.

Additionally, HyperBEAM path syntax reserves `~ & ( ) + =` inside path
segments (`~device@version` hints and hb_singleton operators), so emitted
asset filenames must avoid them — a chunk named `vendor-ui~index-<hash>.js`
returns 500 from a node.

## How to build

```sh
cd odysee-frontend
pnpm install
# Export HOMEPAGE_SCRIPT_ID and HOMEPAGE_PLAN_ID as described in DEPLOY.md.
pnpm run build:manifest
```

Output: `web/dist/public/`. Upload that directory as an Arweave path manifest
(with `index.html` as the manifest index) and serve it from a HyperBEAM node.
No server code is required at runtime; everything under `web/` (the Koa
server) is optional enhancement (see below).

## What changed and why

- **`vite.config.ts` — `base: './'` for builds** (dev server keeps `/`).
  All emitted asset references in `index.html` (`./assets/…`, `./font/…`,
  `./img/…`, the inline `@font-face` urls) and all `url(...)` references in
  emitted CSS (`../img/…`, `./<hashed-asset>`) are relative, so they resolve
  under any prefix. JS-internal chunk/worker URLs are resolved against
  `import.meta.url`, which is prefix-independent by construction.

- **`index.html` — runtime `<base>` bootstrap + path→hash rewrite.** A tiny
  inline script at the top of `<head>` matches a 43-char base64url first path
  segment and injects `<base href="/<ID>/">` before any asset reference is
  parsed, so relative asset URLs always resolve to real manifest paths. It
  also folds any path remainder into the URL hash
  (`/<ID>/@chan` → `/<ID>#/@chan`) so single-segment fallback hits land on
  the right route in hash-routing mode. When no manifest ID is present the
  script is a no-op and relative URLs resolve against the page URL (root
  serving). Keep its regex in sync with `ui/util/manifest-prefix.ts`. The
  copy that a static-manifest build puts ahead of it
  (`staticManifestBootstrapPlugin` in `vite.config.ts`) folds the path at an
  origin root too (`/@chan` → `/#/@chan`).

- **`vite.config.ts` — HyperBEAM-safe emitted filenames.**
  `entryFileNames`/`chunkFileNames`/`assetFileNames` sanitize chunk and asset
  names to `[A-Za-z0-9_.-]` (`sanitizeEmittedName`). The code-splitting group
  merger otherwise joins names with `~`
  (`vendor-ui~index-<hash>.js`), which a node parses as a device hint and
  500s. Verified: zero emitted paths contain `~ & ( ) + =`. A name that starts
  with `priv`, in any case, gets a leading underscore: a node reads such a
  path segment as a private key and answers 404
  (`assets/privacypolicy-<hash>.js` did). Both publishers refuse a path that
  still has one.

- **`ui/util/manifest-prefix.ts` (new).** Runtime detection of the serving
  prefix from `location.pathname`, computed once at module load.
  `manifestPrefix()` returns `'/<ID>'` or `''`. `isServedFromManifest()` is
  true under a prefix and, in a static-manifest build, at any path: a node
  serves that build at an origin root under a name.

- **`ui/index.tsx` — `HashRouter` under manifest serving, `BrowserRouter`
  otherwise** (`AppRouter = isServedFromManifest() ? HashRouter :
BrowserRouter`). See "Routing decision" below.

- **`ui/util/hyperbeamNode.ts` — `hyperbeamNodeOrigin()`.** The node
  serving the app is the node to talk to, so the HyperBEAM base URL is
  `window.location.origin` in every build. The only override is in the
  address the page is opened with, `?hb-node=<origin>`, kept for that tab
  in `sessionStorage`. The static build works at the origin root and under
  a manifest ID, and pins the two homepage IDs.
  `vite.config.ts` never compiles `ODYSEE_HYPERBEAM_NODE_API`,
  `HYPERBEAM_BASE_URL` or `HYPERBEAM_PLAYBACK_URL` into a bundle; the dev
  server and the web server read them and forward the page's node requests
  (see [DEPLOY.md](DEPLOY.md)). The `odysee-hyperbeam-mode` localStorage
  switch continues to work unchanged.

- **`web/src/push-notifications/push-supported.ts` — push disabled under
  manifest serving.** There is no origin-root `/sw.js` to register on a
  HyperBEAM node, so `isPushSupported()` returns false and no service worker
  registration is ever attempted (verified: zero SW registrations, zero
  `/sw.js` requests).

- **`ui/redux/actions/settings.ts`** requests the current and previous
  epoch hours from the pinned Lua program. The newest verified, complete
  selection wins. Both requests can take minutes on a cold store.

- **`ui/effects/use-get-poster.ts`** — the static poster placeholder is
  prefixed with `manifestPrefix()` so it hits a real manifest path.

- **`vite.config.ts` — `ssrTemplatePlugin` rebases tags for Koa.** The tags
  copied into `index-web.html` (the Koa/SSR template) are rewritten from the
  relative `./assets/…` form back to the absolute `/public/assets/…` form the
  Koa server serves, so the enhanced deployment is unaffected by the relative
  base. A static-manifest build emits no legacy-browser fallback bundle.

## Routing decision and tradeoff

**Chosen: hash routing when served from a manifest** (`HashRouter`, URLs of
the form `/<ManifestID>#/@channel/video`), history routing (`BrowserRouter`)
for every other deployment. The runtime `<base>` tag is still injected under
a manifest — it is what makes the relative asset URLs resolve.

History routing with a runtime basename was tried first and rejected against
a live node: the manifest device's index fallback replaces only the FIRST
missing path segment, so `/<ID>/@chan` serves index.html but
`/<ID>/@chan/video` — i.e. every Odysee watch URL — 404s server-side
(confirmed: `/<ID>` 200, `/<ID>/assets/…` 200, `/<ID>/@somechannel/somevideo`
404). Multi-segment deep links therefore cannot work with history routing
under a manifest; the hash keeps the entire app path client-side.

- Hash deep links (`/<ID>#/$/settings`, `/<ID>#/@chan/video`) always load:
  the server only ever sees `/<ID>`.
- React Router's hash history is `<base>`-aware: rendered hrefs are full
  URLs (`http://host/<ID>#/…`), so link clicks are same-document hash
  navigations, not page loads (verified in-browser).
- Single-segment path links (`/<ID>/@chan`) still work: the server falls
  back to index.html and the bootstrap script rewrites the remainder into
  the hash before the app boots.
- In-app link generation and redirects go through the router
  (`Link`/`navigate`/`redux/router`), so they inherit hash mode with no
  changes.

Tradeoffs / accepted edge cases:

- Hash URLs diverge from canonical Odysee paths (share links, SEO, embeds).
  That is inherent to serving from a manifest with single-segment-only
  fallback; the Koa deployment keeps clean history URLs.
- Code reading `window.location.hash` directly (rather than the router
  location) sees `#/path…` under manifest serving; the boot-critical paths
  use the router location, and the remaining direct readers are debug/edge
  surfaces.

- At an origin root the browser path is always `/`, which is also the app's
  home path. The nav button's duplicate-navigation guard compares the two,
  so it is skipped under manifest serving; under `/<ManifestID>/` it never
  fired. The sidebar Home button's scroll-to-top and the homepage pin
  injection make the same comparison: at a root they always run, under
  `/<ManifestID>/` never.
- A root claim name that is exactly 43 chars of `[A-Za-z0-9_-]` would be
  misdetected as a manifest ID when the app is NOT served from a manifest.
  Claim names of that shape are vanishingly rare and the check only triggers
  on the first path segment.
- Two Electron-only tray icons (`img/tray/mac/trayTemplate@2x*.png`) contain
  `@`/space; they pass through from `static/` untouched and are never
  fetched by the web app.
- A handful of flows use raw `window.location.assign('/…')` (auth redirects,
  collections) and would drop the prefix; those flows depend on the Koa
  server/backends and are enhancement-only anyway.
- The favicon swap for notification badges uses the absolute
  `/public/favicon_*.png` config constants and silently no-ops under
  manifest serving (cosmetic).

## What remains served-by-enhancement only (Koa `web/` server)

The static bundle boots and runs without any of these; they light up only
when the app is served by the Koa server in `web/`:

- SSR meta/OG/oEmbed/RSS endpoints and the `index-web.html` template.
- `/$/api/*` routes: homepage content (`content/v2/get`), auth-token
  bridging, HyperBEAM upload/thumbnail write proxies (`hyperbeam-upload`,
  `hyperbeam-thumbnail`, `hyperbeam-auth-device`). Signed-in account
  features and native-message writes route through these proxies.
- `/sw.js` service worker + Firebase push notifications.
- `/$/minVersion/v1/get` version nag (fetched from the configured `URL`
  origin; failure is caught and ignored).

## Local subpath verification

A server mimicking the manifest semantics (single-segment fallback,
multi-segment/nested 404) lives in the session scratchpad
(`manifest-serve/serve.py`). Steps:

```sh
NODE_ENV=production pnpm build
find web/dist/public -type f | grep -E '[~&()+=]'    # must print nothing
ID=FakeManifestID_xxxxxxxxxxxxxxxxxxxxxxxxxxxx   # any 43-char base64url name
mkdir -p /tmp/manifest-root/$ID
cp -R web/dist/public/ /tmp/manifest-root/$ID/
python3 serve.py /tmp/manifest-root 8917
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID            # 200 index.html
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/assets/index-<hash>.js  # 200
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/font/v1/400.woff        # 200
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/img/busy.gif            # 200 (CSS ../img ref)
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/assets/nope.js          # 404 (nested, no fallback)
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/@chan                   # 200 (single-segment fallback)
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8917/$ID/@chan/video             # 404 (multi-segment)
```

In-browser: the app boots at `/<ID>`, hash deep links (`/<ID>#/$/settings`,
`/<ID>#/@channel/video`) render the right routes fully styled,
`/<ID>/@chan` is rewritten to `/<ID>#/@chan` before boot, every asset
request resolves under the prefix, HyperBEAM device calls go to the serving
origin root (`/~odysee-claim@1.0/…`), and the console is free of errors.
