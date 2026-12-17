# Odysee on HyperBEAM Agent Guide

This repository implements Odysee as a standalone OTP application on a pinned
upstream HyperBEAM dependency. The store-first architecture on the current
branch is the source of truth.

## Start here

Before changing code:

1. Read the root `README.md`.
2. Read `docs/architecture.md` and the relevant file under `decisions/`.
3. Read `odysee-frontend/AGENTS.md` before changing browser behavior.
4. Inspect `git status` and preserve unrelated user changes.
5. Identify whether the change belongs in a source store, the single LBRY
   verifier, generic write/query configuration, or the frontend integration
   boundary.

Do not infer architecture from older master/Rave snapshots. If they conflict,
the standalone Ayush/store-first implementation, its decision records, and the
current tests win. Add other-branch capabilities only when they are genuinely
missing and can be expressed without replacing these contracts.

## Repository map

| Path | Ownership |
| --- | --- |
| `src/` | Standalone backend application, source stores, verification modules, node helpers, and manifest publisher. |
| `rebar.config` | Pinned upstream HyperBEAM dependency and build configuration. |
| `config.json` | Cookie-auth, match-index, stores, and manifest-hook demo configuration. |
| `odysee-frontend/` | Static React application and the sole frontend integration boundary. |
| `docs/` | Maintained architecture and operator documentation. |
| `decisions/` | Durable architectural decisions. |
| `RUN_DEMO.md` | Working local launch and end-to-end examples. |

There is no tracked `hyperbeam/` fork. Never recreate it for an application
change. HyperBEAM source is an upstream dependency under `_build/*/lib/hb` and
is read-only.

## System contract

```text
Static manifest browser
    -> generic HyperBEAM HTTP/message/query routes
    -> local cache or store-first Odysee/LBRY sources
    -> verified immutable evidence
```

- Historical Odysee services are locators or byte sources behind stores.
- Native uploads, profiles, comments, reactions, playlists, subscriptions,
  preference snapshots, and revisions are generic committed messages written through the
  selected wallet signer and discovered with `query@1.0`.
- Production uses the manifest frontend served by the node. Do not introduce a
  required SSR/proxy product path.
- Browser product code must not call Commentron, Lbryio, the SDK proxy,
  Lighthouse, Meilisearch, recommendations, geo, or other Web2 services as an
  alternate data mode.

## Architectural invariants

1. **Upstream HyperBEAM is a dependency.** Keep product code in this
   application. Use the pinned upstream runtime unchanged.
2. **Historical reads are reads by ID.** Legacy transactions, descriptors and
   blobs are read by ID through the node's stores; `odysee-store@1.0` serves
   them behind `hb_store_device` (see [LBRY units](docs/lbry-units.md)). The
   page reads an LBRY transaction by its TxID, a claim's current transaction
   through the claim table (`~lbry@1.0/claims/<claim-id>`), and names through
   `~search-index@1.0`, and checks every unit from its bytes in
   `odysee-frontend/ui/util/lbryUnits.ts`. Keep the stock store stack for
   native messages and Arweave IDs.
   The [manifest worker](decisions/legacy-playback.md) verifies the transaction,
   descriptor and blobs before serving plaintext slices to the player.
3. **Writes are generic committed messages.** Do not add application upload,
   comment, account, reaction, playlist, subscription, preference-persistence,
   or moderation devices when a signed message plus exact query expresses the
   contract. A narrow request-authenticated cryptographic boundary may seal or
   open private payloads, but it must not own storage or revision behavior.
4. **One LBRY commitment device.** `lbry@1.0` verifies every evidence kind.
   Do not restore the old family of per-kind codec devices.
5. **Immutable reads are exact.** An immutable ID or outpoint must return that
   object, never a mutable current replacement.
6. **Names are locators.** URI and claim-ID resolution may change; the resolved
   evidence has an immutable identity.
7. **Discovery returns locators.** Query/search results are hydrated separately
   by immutable read.
8. **Source bytes fail closed.** Recompute transaction and SHA-384 identities
   before serving or caching evidence.
9. **Credentials are request-only.** Never persist cookies, tokens, private
   keys, or auth carriers in a public message.
10. **Native state is append-only.** Edits, deletes, reactions, moderation, and
    metadata updates write a new signed item and a `reference@1.0` set, not
    mutation.
11. **Indexes are not authority.** Match/full-text indexes locate messages;
    committed messages and verified source evidence remain authoritative.
12. **Observed diagnostics report reality.** Do not fabricate devices, calls,
    backends, or verification state.
13. **Content restrictions are node policy.** Stock `blacklist@1.0` checks
    IDs at request time. Response and geographic checks require upstream
    support. Check global providers before country providers. The browser
    renders decisions without fetching policy lists or viewer location.
14. **Search controls stay server-side.** Product filters, sort order, time
    bounds, limit, and cursor are mapped in the frontend integration layer and
    sent through generic `search-index@1.0`; never post-filter ranked pages in
    React.

1. **Immutable reads are ID-first.** A read for an immutable ID returns that
   exact object. It must never silently resolve to an unrelated current claim
   version.
2. **Discovery returns locators.** Exact query and full-text search return IDs
   or paths. Callers hydrate objects separately through normal store reads and
   preserve the returned order.
3. **Generic devices stay generic.** Upstream-style `query@1.0`, `cache@1.0`,
   `auth-hook@1.0`, message `/id` behavior, and the generic `search-index@1.0`
   must remain reusable.
   Do not add Odysee ranking, moderation, grouping, pagination, hydration, or
   compatibility semantics to them.
4. **Product behavior belongs in narrow devices.** Odysee contracts and legacy
   normalization belong in explicit Odysee devices. Do not recreate a broad
   SDK proxy device.
5. **Source formats stay separate from product semantics.** LBRY transaction,
   claim, descriptor, blob, and header verification belongs in
   LBRY codecs and core libraries, not in React or product adapters.
6. **Stores source objects; devices implement behavior.** A store may locate,
   normalize, verify, and return an object. It must not become a second
   playback, search, or UI adapter.
7. **Hydration has one integration boundary.** SDK-compatible claim shape,
   Redux ingestion, merged legacy/native lists, deduplication, and stable sort
   belong in the frontend integration layer, not in page-specific fixes.
8. **Credentials are request-only.** Cookies, auth tokens, private keys, and
   credential carriers must be stripped before public messages are signed,
   cached, indexed, or persisted.
9. **Indexes are not sources of truth.** Chainquery and the search index discover
   objects. Native messages and verified source evidence remain authoritative.
10. **Native state changes are append-only.** Comment edits, comment controls,
    upload metadata updates, deletes, and mutable references create signed new
    state or revisions; they do not mutate immutable messages.
11. **Native social writes use generic messages.** Comments, reactions, public
    playlists, and follows/subscriptions are committed through the selected signer and
    discovered with `query@1.0`; do not add product write devices or legacy API
    fallbacks for these flows.
12. **Compatibility sourcing remains observable.** Weaker player-proxy or
    legacy-source boundaries must be represented honestly in response metadata
    and diagnostics.
13. **Observed diagnostics report reality.** Debug graph activity, call counts,
    edges, backends, and stores must come from actual request events. Never add
    fictitious nodes, inferred calls, or hardcoded active paths.

## Change Ownership

Use this ownership table before implementing a fix:

| Concern | Correct location |
| --- | --- |
| LBRY evidence construction or verification | `src/dev_lbry.erl` and the shared `src/lib_lbry_*.erl` libraries. |
| Historical lookup, playback bytes, cache warming, or source normalization | `src/dev_odysee_store*.erl` and `src/lib_odysee_*.erl`. Use stock HyperBEAM. |
| Node store stack, cookie hook, match index, or manifest publishing | `src/hb_odysee_node.erl`, `src/hb_odysee_ui.erl`, and `config.json`. |
| Generic full-text search | `src/dev_search_index*.erl`, [offline measurements](scripts/search/README.md) and [device contract](docs/search-index.md). The device names no application key and has no node policy. Page filters and the message keys they name belong in `odysee-frontend/ui/util/hyperbeamSearch.ts` ([page requests](docs/search-requests.md)). The legacy image's messages belong in `scripts/search/search_legacy.erl`. |
| Authenticated preference encryption/decryption | `src/dev_seal.erl` (`seal@1.0`); persistence and reference projection remain generic writes plus frontend hydration. |
| Private-playlist envelope encryption | Shared WeaveMail client primitives in `odysee-frontend/ui/util/weavemail.ts` (vendored from PermawebOS-Browser), keyed to the owner's Gateway Wallet via `~secret@1.0/export`; persistence and reference projection remain generic writes plus frontend hydration. Do not add a private-playlist or WeaveMail HTTP device, and do not reimplement the envelope. |
| Browser routing, hydration, upload/comment messages, and SDK-shaped Redux adaptation | `odysee-frontend/ui/lbry.ts`, `ui/util/hyperbeam.ts`, and related services. |
| Rendering only | React components. |
| Global or geographic content-policy evaluation | Upstream `blacklist@1.0`. See [content restrictions](docs/content-restrictions.md). |

Do not fix a store or identity defect in a page component. Search for existing
helpers before creating another transport or normalization path.

The player reports one view at 30 seconds through `views@1.0/view`.
Keep distinct viewer markers in the standard store. Batch totals through
`views@1.0/view-count` and add the [read-only snapshot](docs/views.md#cutover).
Never import counts on demand or contact the legacy view service.

## Native identity and writes

A native channel is a stock `reference@1.0` whose value is a signed profile
item; the init's ID is the channel's ID and its signer owns the channel.
Display-name, bio and avatar/banner edits write a new item with the same
handle and set the reference. Keep authentication/Google linking separate.

Upload revision ownership is clarified by
`decisions/native-upload-projection.md`: generic immutable writes and verified
shared projection. Search indexes each upload message, root, edit or delete,
as written and selects no version. Public channel/Following search uses the
shared indexed corpus and server-side filters/pagination.
Older upload-device/SSR instructions below do not override that decision.

For wallet selection and write transport, follow `decisions/wallet-signers.md`
and `docs/wallet-validation.md` over older cookie-only route examples below.
Gateway signup calls `/~secret@1.0/generate?persist=client`. The browser holds the
Gateway Wallet in Secure, HttpOnly cookies. Sign the explicit `payload`
with `secret@1.0`. Forward ANS-104 metadata and keep video local as in
[stock writes](decisions/stock-writes.md#where-a-write-goes).
Browser accounts use the selected wallet's address and signed ANS-104
items without credentials. Keep selection, signature validation and
transport in `odysee-frontend/ui/util/walletSigner.ts`. Local profile and
provider hints grant no authority. Never switch signers on a rejected write.

Uploads:

- Write bytes first. Gateway uses multipart and a final `/id&committers=all`
  stage. Browser accounts use signed ANS-104 items.
- Keep video on the serving node. Never enqueue items signed with a disposable
  key. For compatible MP4, the selected wallet signs an HLS playlist binding
  the pieces. See `decisions/hls-video.md`.
- Write the metadata as a signed ANS-110 item and a stock `reference@1.0`
  init naming it. The init's ID is the upload's ID. An edit writes a new
  item and sets the reference; a delete sets it to a tombstone.
- Resolve/list uploads through the match index and exact immutable reads.
- Never enter the legacy transcode/TUS path in HyperBEAM mode.
- Never persist browser `File` or transient pipeline objects.

Comments:

- Write each root or reply as a signed item and a stock `reference@1.0` init
  naming it. The init's ID is the comment's ID. An edit writes a new item in
  the same place and sets the reference; a delete sets it to a tombstone.
- Discover the items through one target-wide `query@1.0/only` request, and
  each item's comment through a `reference-value` query.
- Hydrate and verify each exact immutable ID and derive ownership from the
  reference's authority.
- A claimed profile is displayable only when its profile message verifies
  under the same committer.
- Do not silently fall back to Commentron or legacy APIs.

Reactions:

- A video or comment like/dislike is a stock `reference@1.0` per reactor and
  target: an `odysee-reaction@1.0` item and an init naming it that carries
  `reference-type: odysee-reaction`, `target` and `subject`. A switch or a
  clear is a new item (`none` for a clear) and a `set`.
- Discover inits with exact `query@1.0/only` on those keys; keep those whose
  authority is their signer; the head and its item, signed by that authority,
  come from `nativeReferences.ts`.
- Project one current reaction per signer and target; of one signer's several
  inits follow the newest head, so duplicates never inflate counts.
- Never derive authority from claimed profile or channel fields and never call
  the legacy reaction API.

Playlists:

- Public playlists are generic `odysee-playlist@1.0` messages. Private
  playlists are generic `odysee-private-playlist@1.0` ciphertext messages.
  Neither is an LBRY collection claim or custom playlist write device.
- Store ordered immutable native IDs or legacy outpoints only. Resolve local
  browser URIs before save; never persist mutable claim IDs as item identity.
- The pinned external `reference@1.0` init commitment supplies the stable
  public playlist ID. Every later save writes a new immutable full snapshot and a
  strictly newer same-owner set message while preserving the public URL.
- Hydrate and verify every init, set, and selected snapshot. Authority comes
  from the init commitment's committer; reject foreign writers, stale or tied
  updates, and snapshots owned by another committer.
- New and copied playlists default private. The browser exports the verified
  owner's Gateway Wallet through `~secret@1.0/export`, holds it in memory only,
  and uses the shared WeaveMail primitives in `ui/util/weavemail.ts` to seal
  the AES-256-GCM envelope to that wallet before the generic write. Encryption
  and decryption stay in the browser; no plaintext, content key,
  private-playlist device, or WeaveMail HTTP route belongs on the node, and
  the browser never generates or persists a key of its own.
- Private-to-public conversion advances the existing reference to a plaintext
  public snapshot and is irreversible. Never offer public-to-private because
  already-public history cannot be revoked.
- Keep Queue, Watch Later, Favorites, and failed-save recovery drafts local.
  User-created playlist create/edit/add/remove operations always commit on
  Save; do not expose a separate publish/republish action. Do not
  restore channel selection, URL names, bids, confirmations, support, or
  `collection_*` SDK calls. Deletion uses a same-owner metadata-free tombstone
  and generic reference set; see `decisions/playlist-deletion.md`. The stable
  URL becomes deleted while exact public/private snapshots retain their access rules.

User preferences:

- Store only encrypted `odysee-preferences@1.0` immutable snapshots through
  the generic message commit.
- Use the canonical `reference@1.0` init commitment as stable identity and
  strictly newer same-owner set messages as the head. Query references with
  the authenticated owner as an indexed selector, bind that field to the exact
  verified committer, and verify every reference and snapshot. Reject foreign,
  stale, tied, or owner-mismatched state. Retain the newest exact-verified state
  per owner while the query index catches up so queued saves advance one chain.
- `seal@1.0` is a seal/open/owner crypto boundary only. It must
  authenticate through the cookie wallet, return `no-store, private`,
  and never persist plaintext, credentials, or wallet material.
- Do not let the preference blob shadow native follows, moderation/blocked
  state, or local/private collection drafts. Do not fall back to legacy wallet
  sync when a native preference request fails.

Subscriptions:

- An account's free channel follows are one stock `reference@1.0`, not paid
  memberships and not a custom device: an `odysee-subscription@1.0` item of
  type `follows` listing each followed channel (stable native profile ID or
  full legacy channel claim ID) with its bell, and an init carrying
  `reference-type: odysee-follows` and the account's `profile-id`.
- Follow, bell change, unfollow and re-follow write the new list and a `set`.
  Only the reference the account's owner signed counts.
- Redux/local storage is only an optimistic cache; hydrate the authoritative
  list from the reference's head whenever the active account changes. Never
  call the legacy subscription API or wallet sync.

Creator hide, pin and heart are one stock `reference@1.0` per content owner and
content (an `odysee-comment-control@1.0` `comment-controls` list, init keys
`reference-type: odysee-comment-controls` and `target`); channel blocks are one
per owner (`comment-blocks`, init key `content-owner`). Only the content
committer's reference counts. Moderation delegates and blocked-word settings
remain unimplemented and must follow the same reference pattern and authority
checks.

## Frontend rules

- A page's node is the origin that served it, in every build. Nothing built
  into a page may name another: no build variable or tag in `index.html`.
  The address a page is opened with may name one for that tab
  (`?hb-node=<origin>`, kept in `sessionStorage` only); such a node serves
  reads and browser-wallet writes, not Gateway Wallet writes.
  `ODYSEE_HYPERBEAM_NODE_API` tells the dev server and the web server which
  node to forward to; it is never compiled into a bundle and is not a
  Legacy/HyperBEAM mode switch.
- Install the host-level legacy fetch guard before application imports.
- Fail legacy-only SDK methods before transport and disable Sockety,
  Odysee livestream API/signaling/WHIP, and short-URL calls in HyperBEAM mode
  until native contracts exist.
- Manifest builds use hash routing, relative assets, and node-safe content
  types. Pin the signed plan and Lua IDs at build time. Resolve only the
  current and previous hours through stock Lua on the serving origin.
  Verify the signed hashpath and response bytes before showing rows.
- Bare native `lbry://<name>` resolution uses the upload index and immutable
  hydration.
- Cookie-sensitive writes must use the same site/origin as the manifest.
- Keep account signup name-only: no email, password, or Web2 account call.
- Do not fetch viewer locale or content-restriction lists in the browser.
  Render the enforcing node's `451` and `503 location-unavailable` results.

### Search and query

Keep these surfaces distinct:

- `query@1.0`: generic exact structured discovery over stored messages.
- `search-index@1.0`: generic full-text and exact-value discovery over every
  committed message, with no application keys in the device. It is the only
  full-text device used by Odysee.

Odysee search filters and sort options must reach `search-index@1.0` as
`where`, `not`, `since`, `until` and `sort`; browser post-filtering breaks
ranking and pagination. Search responses expose ordered immutable locators,
and hydration happens afterward. Indexing a message must not mutate it.

### Comments and moderation

- A comment is a signed item and a stock `reference@1.0` init naming it; the
  init's ID is the comment's. Edits are new items and sets; deletes set a
  tombstone.
- One target-wide `query@1.0/only` discovery request finds the items; product
  logic finds each comment's reference, selects its head with the device's
  rules, and handles hierarchy, counts, sorting, moderation and pagination.
- Channel-owner hide, pin and creator-heart are lists in one stock
  `reference@1.0` per owner and content; creator channel blocks are a list in
  one per owner. Each change is a new `odysee-comment-control@1.0` item and a
  set; only the content committer's reference counts.
- Historical Commentron comments and controls are not served; browser code
  must not call Commentron directly.

### Reactions

- A reaction is a stock `reference@1.0` per reactor and target, its value an
  `odysee-reaction@1.0` item; a toggle, switch or clear is a new item and a set.
- Query only returns init locators. Verify each init, its head and the item,
  and derive ownership from the init's signer; project one current reaction
  per signer and target.
- Browser actions must not call the legacy reaction API.

### Playlists

- Public playlists are immutable `odysee-playlist@1.0` snapshots written through
  the generic committed-message path, not LBRY collection claims or a custom
  device.
- Playlist items are ordered immutable native IDs or legacy outpoints. Resolve
  browser URIs before saving and reject mutable claim IDs as stored identity.
- Creating or saving a user playlist commits a new immutable snapshot
  automatically. The canonical `reference@1.0` init ID stays stable and later
  same-owner set messages advance its head without changing the share URL.
- Queue, Watch Later, Favorites, and failed-save recovery drafts remain local.
  Do not expose explicit publish, republish, blockchain channel, bid, or claim
  lifecycle controls.

### Follows and subscriptions

- An account's free channel follows are one stock `reference@1.0` whose value
  is an `odysee-subscription@1.0` follow list, written through the generic
  committed-message path, not the legacy subscription API or a custom device.
- Follow, notification-preference updates, unfollow, and re-follow each write
  the new list and a set on that reference.
- Query results are init locators. Verify the init, its head and the list, and
  accept the list only when the account's owner signed them.
- Legacy subscription import, aggregate subscriber counts, paid memberships,
  and Following-feed aggregation are separate contracts.

### Uploads and thumbnails

- An upload is a stock `reference@1.0` whose value is a signed ANS-110 item.
  The page resolves the head with stock reads and `~query@1.0` lookups.
- Metadata changes and deletes set the reference while retaining immutable
  items, media and history.
- Thumbnail bytes use signed generic `cache@1.0/write`. The SSR server holds
  `HYPERBEAM_CACHE_WRITER_JWK`; the browser never receives it. Its address must
  be trusted in the node's `cache_writers` option.

### Authentication

- The normal request hook is `auth-hook@1.0` with `cookie@1.0` as the secret
  provider.
- Same-origin SSR bridges exist where browser cookies cannot cross origins or a
  server-held signer is required. They are transport/security boundaries, not a
  second data mode.
- The internal compatibility subscription implementation is not the native
  follow write path. Native follows are generic committed messages.

## Local Services

The normal local stack is:

| Service | Address | Purpose |
| --- | --- | --- |
| Meilisearch | `http://127.0.0.1:7700` | Odysee claim-search index |
| HyperBEAM | `http://127.0.0.1:18785` | Runtime, devices, and stores |
| Frontend SSR | `http://localhost:9090` | Browser application and same-origin bridges |

Start Meilisearch from its sibling checkout when needed:

```sh
../meilisearch/target/release/meilisearch --http-addr 127.0.0.1:7700
```

Build and start HyperBEAM:

```sh
cd hyperbeam
HOME=/tmp/odysee-hb-home rebar3 as hyperbeam compile
HOME=/tmp/odysee-hb-home HB_PORT=18785 rebar3 device local
```

Install and start the frontend:

```sh
cd odysee-frontend
corepack enable
corepack prepare pnpm@10.33.0 --activate
pnpm install
ODYSEE_HYPERBEAM_NODE_API=http://127.0.0.1:18785 pnpm run dev:web-server
```

Keep required services running while the user tests. If a required service
dies, restart it promptly and verify its listener. Run only one frontend
`dev:web-server` supervisor; duplicate asset watchers can terminate or race the
SSR child process.

Useful health checks:

```sh
curl http://127.0.0.1:7700/health
curl http://127.0.0.1:18785/~meta@1.0/info
curl -I http://127.0.0.1:9090/
ss -ltnp | rg ':(7700|9090|18785)\b'
pgrep -af 'meilisearch|rebar3.*device|dev-web-server|web/index.js'
```

Never commit credentials. Chainquery access is read-only for the importer, and
Meilisearch credentials belong in environment variables. Use the documented
checkpoint/staging-index rebuild flow rather than bulk-rebuilding a live index
in place.

## Validation Requirements

Complete the full affected workflow, not only the narrow function that changed.
Choose the broadest practical checks for the touched boundary.

Backend baseline:

```sh
rebar3 compile
rebar3 device package
rebar3 device verify
scripts/check-device-packages.escript
HB_PORT=0 rebar3 device test --with-core
```

Frontend baseline:

```sh
cd odysee-frontend
pnpm run typecheck:tsc
pnpm run check
pnpm run test:native-comments
pnpm run test:native-message-verification
pnpm run test:hyperbeam-session
pnpm run test:native-comment-controls
pnpm run test:native-reactions
pnpm run test:native-playlists
pnpm run test:native-subscriptions
pnpm run test:native-preferences
pnpm run test:static-manifest
pnpm run test:manifest-homepage
# Export HOMEPAGE_SCRIPT_ID and HOMEPAGE_PLAN_ID from DEPLOY.md first.
pnpm run build:manifest
```

Run the cookie-owned browser lifecycle against a configured node when auth,
uploads, or comments change:

```sh
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-comments
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-reactions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-playlists
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-subscriptions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-preferences
```

Always run `git diff --check`. Report skipped, timed-out, or environment-blocked
tests plainly; a compile or unit test alone does not prove the browser flow.

## Documentation and Git hygiene

- Update `README.md`, `docs/`, `decisions/`, and this guide when architecture,
  ownership, public operations, identity, configuration, or validation changes.
- Preserve unrelated user changes in a dirty worktree.
- Do not commit credentials, generated manifests, build output, dependency
  trees, caches, logs, or local node keys.
- Do not create commits unless the user asks.
- Do not rewrite or force-push shared history.
- Remove obsolete experimental artifacts while leaving unrelated files alone.
