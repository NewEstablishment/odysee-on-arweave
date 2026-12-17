# Odysee on HyperBEAM

This repository is an Odysee-specific application built on upstream
HyperBEAM. It is deliberately not a fork of the HyperBEAM runtime.

The architecture is store-first:

```text
Static manifest frontend
    -> generic HyperBEAM HTTP routes
    -> generic committed messages and exact query
    -> stock stores, odysee-store@1.0, or remote nodes
```

Legacy Odysee and LBRY services locate or transport source bytes for historical
content. They are not browser backends. The source device validates those bytes
and produces content-addressed `lbry@1.0` evidence before serving or caching
them.

## Source of truth

The current implementation follows these decisions:

- [`decisions/hb-dependency.md`](decisions/hb-dependency.md): depend on a pinned
  upstream HyperBEAM revision instead of vendoring the runtime.
- [Historical reads](decisions/store-devices.md) use `odysee-store@1.0` and
  [browser verification](decisions/legacy-playback.md). Native messages
  use the stock store stack.
- [`decisions/single-commitment-device.md`](decisions/single-commitment-device.md):
  one `lbry@1.0` verification device covers all LBRY evidence kinds.
- [`decisions/content-restrictions.md`](decisions/content-restrictions.md):
  content policy and geographic enforcement belong to the serving node.
- [`decisions/native-user-preferences.md`](decisions/native-user-preferences.md):
  private settings use encrypted immutable snapshots and a generic stable
  reference head.
- [`decisions/private-playlists.md`](decisions/private-playlists.md): private
  playlists use owner-bound encrypted snapshots and can advance the same
  stable reference to a public snapshot exactly once.
- [`docs/architecture.md`](docs/architecture.md): full trust, node-role, read,
  and write architecture.
- [`docs/content-restrictions.md`](docs/content-restrictions.md): policy schema,
  offline country data, node configuration, and rollout.
- [`ARCHITECTURE_READ_PATH.md`](ARCHITECTURE_READ_PATH.md): traced HTTP read
  path with implementation references.
- [`RUN_DEMO.md`](RUN_DEMO.md): local operation and end-to-end examples.

When an older branch or document conflicts with these decisions and the current
code, this store-first architecture wins.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `src/dev_<name>.erl` | The devices: `lbry@1.0`, `search@1.0`, `odysee-store@1.0`, `odysee-auth@1.0`, `odysee-preference@1.0`, `odysee-file@1.0`. `dev_<name>_*.erl` are a device's helpers and `lib_*.erl` are libraries a device names with `-device_libraries`; Forge packs both into the device's archive, with the files in `src/dev_<name>/priv/`. |
| `src/hb_odysee_*.erl` | Seed-node and UI helpers. |
| `odysee-frontend/` | The static React application and its HyperBEAM integration layer. It builds and deploys on its own. |
| `docs/` | Architecture, data sourcing, evidence model, search, and node-operation documentation. |
| `decisions/` | Durable architectural decisions and their tradeoffs. |
| `scripts/` | Operational scripts used by this architecture. |
| `rebar.config` | The Forge device template, with HyperBEAM and the Forge plugin pinned to v0.11.1. |
| `config.json` | Demo node configuration for cookie-authenticated committed writes and store-first reads. |

There is intentionally no tracked `hyperbeam/` source tree. HyperBEAM is the
dependency under `_build/*/lib/hb`; product code stays in this repository's
`src/` directory.

## Runtime boundaries

### Devices

The application minimizes custom device surface:

| Device | Role |
| --- | --- |
| `odysee-store@1.0` | Resolves historical locators and serves evidence, whole descriptors and encrypted blobs. |
| `lbry@1.0` | Verifies transactions, claim outputs, channels, streams, descriptors, blobs, and attestations from their native evidence. |
| `search@1.0` | Generic local full-text indexing and lookup. It is not an Odysee SDK proxy. |
| `odysee-file@1.0` | Counts [daily viewers](docs/views.md) and adds the read-only historical snapshot. |
| `search-index@1.0` | [Store-backed search](docs/search-index.md) in the candidate launcher. [Node policy](scripts/search/odysee.json) binds native fields and selects a legacy store projection. See the [write contract](docs/search-index.md#what-the-page-writes) and [parity report](docs/search-parity.md). |
| `odysee-auth@1.0` | Compatibility authentication helper where an existing session must be translated. It is not the native account model. |
| `blacklist@1.0` (upstream) | Checks request IDs against the node's configured blacklist. |
| `odysee-preference@1.0` | Authenticated seal/open boundary for private preference ciphertext. It stores no state and owns no reference semantics. |

There are no `odysee-claim@1.0`, `odysee-stream@1.0`,
`odysee-upload@1.0`, or `odysee-comment@1.0` application devices in the active
architecture. Strings such as `odysee-upload@1.0` and
`odysee-comment@1.0` are message schemas used for generic writes and queries,
not executable device endpoints.

### Stores

Inherit the kernel's default stores and match index. The primary LMDB
stores Gateway commits and signed ANS-104 items. The
candidate launcher runs the node under `_build/candidate/<port>` so
the default relative paths remain private to that run.

## Identity

| Object | Identity |
| --- | --- |
| Native message | Its committed HyperBEAM message ID. |
| Legacy claim output | Immutable `<txid>:<nout>` outpoint. |
| Legacy transaction | Display-order 64-character transaction ID. |
| Legacy blob or descriptor | 96-character SHA-384 hash. |
| Legacy claim ID | Mutable locator for the current claim state. |
| Name or URI | Mutable lookup input, never immutable identity. |
| Native comment revision | Its own immutable message ID, linked to a logical root comment. |
| Native reaction revision | Its own immutable message ID, linked through stable logical reaction and version references. |
| Native playlist snapshot | Any verified commitment ID for its immutable message. Later saved payloads receive new exact-read IDs. |
| Native preference snapshot | Its verified immutable message ID. |
| Native preference state | The canonical `reference@1.0` init commitment ID; same-owner set messages advance its snapshot value. |

Read exact native IDs through `/~cache@1.0/read` on both plain and named
hosts. Resolve mutable names and claim IDs through `odysee-store@1.0`.

## Historical reads and playback

Fetch an exact legacy output with
`GET /~odysee-store@1.0/outpoint?outpoint-id=<ID>&accept-bundle=true` and
`Accept: application/json`. The device returns `output` and `proof` from
local storage on both plain and named hosts. A missing record or one
without that LBRY outpoint commitment returns 404.
The browser checks the transaction and outpoint hashes,
then sends the committed fields and proof to `POST /~lbry@1.0/verify-outpoint`.
See [exact evidence replay](decisions/legacy-exact-id.md).

Percent-encode the query values in these examples.

```text
/~odysee-store@1.0/read?read=odysee/claim/<uri>
/~odysee-store@1.0/read?read=odysee/claim-id/<claim-id>
/~odysee-store@1.0/read?read=odysee/stream-id/<txid>:<nout>&accept-bundle=true
/~odysee-store@1.0/read?read=odysee/outpoint/<txid>/<nout>
/~odysee-store@1.0/list?list=<channel-id>/claim-outputs
/~odysee-store@1.0/descriptor?hash=<descriptor-sha384-hex>
/~odysee-store@1.0/blob?hash=<blob-sha384-hex>
```

The source device verifies the transaction, descriptor and encrypted blobs
before serving them. Mutable reads use `cache-control: no-store, no-cache`.

The manifest [playback worker](decisions/legacy-playback.md) checks the
raw transaction against the selected outpoint, reads the descriptor hash
from that output and verifies the descriptor and each encrypted blob before
decryption. Only the worker handles video byte ranges. Legacy playback and
downloads require a secure context (HTTPS or loopback) and service workers.
A separate data origin must allow cross-origin GETs.

## Native account and writes

Gateway Wallet is the default. Users can also choose Wander, PermawebOS or
a web wallet at a trusted HTTPS URL during signup or login. Only a verified
profile whose committer matches the selected wallet restores an account.
Local storage holds a profile and provider hint.

Gateway signup uses
`GET /~secret@1.0/generate?persist=client`. HyperBEAM returns Secure,
HttpOnly cookies. The browser holds the wallet across node restarts.
Serve the page and node on one HTTPS origin (localhost works for development).
The node handles the key while signing. Losing the cookies loses the wallet.

### Where a write goes

Browser wallets sign ANS-104 locally. Gateway Wallet signs the explicit
`payload` through `~message@1.0/commit` with `no-cache,no-store` and
`Accept: application/ans104`. The node uses `commitment-device=ans104@1.0`.
The page reads the bundler origin from `GET /~meta@1.0/info/bundler-ans104`
once per node and posts the signed bytes without cookies to the node's
`/~relay@1.0/call`. The relay sends the item as `application/ans104` to
the named bundler's `/~bundler@1.0/tx`. The page checks the returned `id`
header against the signed item ID. Once they match, the page sends the
same bytes to the node's `/~ans104@1.0/deserialize&cache-control=no-cache,store`
and checks the ANS-104 commitment under that ID. Only this local step retries.
This includes HLS playlists, upload records, wallet-signed images and encrypted snapshots.
A 402 refuses the save without retry. The bundler operator pays for the L1
transaction. Its service policy determines any user allowance.

Stock relay policy blocks loopback destinations. When `CANDIDATE_BUNDLER_URL`
names a loopback stand-in, `scripts/candidate.sh` sets `hosts-allowed` to
that host alone and `hosts-block-internal` to `false` on the test node.

Video pieces, whole videos and thumbnails signed by a disposable key stay
local. The browser appends `/id&committers=all` to the store request for
these items to avoid downloading the bytes again.
Gateway stores whole videos with a multipart commit.
Neither route queues a bundle. See [stock writes](decisions/stock-writes.md#where-a-write-goes)
for the wire requests and [validation](docs/wallet-validation.md#how-to-repeat)
for isolated tests. Private preferences and private playlists require Gateway Wallet.

### Uploads

Native profiles support owner-authorized display-name, bio, avatar and banner
editing through generic append-only metadata snapshots. The original profile
ID and handle remain stable; exact historical reads are preserved. See
[profile revisions](decisions/native-profile-revisions.md). Google account
linking and recovery remain a separate authentication workstream.

For compatible H.264 MP4, the browser writes an initialization item,
keyframe-aligned fMP4 pieces and a [signed HLS playlist](decisions/hls-video.md).
The selected wallet signs the playlist and the upload record. Browser
wallets need two signing requests regardless of segment count. A temporary
key signs the pieces for all four wallet choices.
The player checks the playlist hash and each piece before playback or download.
Download assembles an fMP4 with the original encoded streams. Other inputs
retain the single-file upload and download path.

Gateway Wallet submits a whole video as a multipart `payload` and appends
`/id&committers=all` to the commit sequence to avoid echoing the file.
Each signer then writes an `odysee-upload@1.0` index record that links
the name and metadata to the immutable data ID. Bare `lbry://<name>`
resolution queries that record and hydrates the immutable object before
any historical claim of the same name.
The uploads page queries the same records. A native record's signing profile
is exposed as its channel only when both exact messages verify under the same
committer. This also drives publisher selection, channel routing and
creator controls.

The browser skips generated scrub previews for HyperBEAM media to avoid
seeking through the video with a second hidden player.

Native channel profiles are normalized at the frontend integration boundary
into the same claim shape consumed by Redux and channel pages. Their permanent
URI binds the display name to the full immutable profile ID, while exact
hydration and committer verification remain authoritative; raw node transport
headers never become profile fields. Native publish and channel rendering do
not invoke legacy channel signing, reward-address, or livestream-status calls.
When a HyperBEAM node is configured, the SDK facade rejects `channel_sign`
before transport and the browser fetch guard blocks the legacy SDK proxy as a
second boundary. Livestream operations that still require a legacy channel
signature remain unavailable until they have a native contract.

The manifest does not poll the legacy Odysee degraded-performance endpoint.
Historical remote thumbnail sources render directly in HyperBEAM mode;
inherited `thumbnails.odycdn.com` optimizer URLs are unwrapped, and built-in
wallpaper/placeholder assets are served from the manifest itself.

Homepage and category `claim_search` requests map filters, ordering, and
pagination to generic `search@1.0` requests, then hydrate the returned ordered
immutable locators through exact reads. Public native channel and Following
content uses the same search index after verified upload projection. Owner
libraries/account summaries use exact query and verified revision projection.
Following preserves discovery pagination when individual records cannot be
hydrated and resets list state when followed channels change. See the
[Following acceptance notes](docs/following-feed-acceptance.md) for tested
boundaries and the remaining live mixed-source rehearsal.
The compatibility `/$/discover` route remains available for tag, type, order,
and freshness links; named materialized categories use their own `/$/<name>`
routes.

There is no legacy transcoder or TUS preparation path in HyperBEAM mode.
Transient `File` and pipeline objects are excluded from persisted Redux state.

Upload metadata edits and deletes are generic same-owner revisions. Full metadata
snapshots preserve explicit clears, tags and languages; deletes hide current
discovery while preserving immutable history. Exact version routes stay exact.
Run the operator upload search worker alongside Meilisearch so only verified
current snapshots enter ranked discovery:

```sh
node --experimental-strip-types scripts/reindex-node-uploads-to-search.mjs --watch
```

See [upload projection](decisions/native-upload-projection.md) for identity,
concurrency, search ownership and validation. The worker uses `HYPERBEAM_BASE_URL`,
`MEILI_URL`, `MEILI_INDEX` and optional `MEILI_MASTER_KEY`/`ODYSEE_SEARCH_API_KEY`.

### Comments

The selected wallet signs each comment. `query@1.0/only` discovers them from the
match index, then the frontend hydrates and verifies exact immutable IDs.

- Roots and replies are committed messages.
- Edits and author deletes are append-only revisions.
- A revision must be contiguous and owned by the same verified committer.
- Claimed profile fields never establish authority; the profile message must
  verify under the same committer.
- Creator hide, pin, heart, and channel-block actions are append-only
  `odysee-comment-control@1.0` messages authorized by the verified content
  committer. Delegates, blocked-word settings, and additional emoji reaction
  types remain unsupported until they have native message contracts.

The normal UI does not call Commentron, the legacy LBRY API, or an Odysee SDK
proxy for comments.

### Content restrictions

Stock HyperBEAM v0.11.1 provides a `blacklist@1.0` request hook for message
IDs. Typed LBRY subjects, response checks and geographic rules require
[additional upstream support](docs/content-restrictions.md).

The browser renders node `451` and affected `503 location-unavailable`
responses. It does not download policy lists or determine the viewer's locale.

### Reactions

The selected wallet signs video and comment likes and dislikes as
`odysee-reaction@1.0` messages. One target-wide
`query@1.0/only` request discovers immutable paths, then the frontend hydrates
and verifies every commitment and committer before counting it.

- Like, dislike, switch, and remove operations are append-only.
- Revisions link through signed `reaction-ref`, `version-ref`,
  `revision-of`, and `previous-version` fields.
- Only contiguous revisions from the root reaction's verified committer are
  accepted.
- Multiple roots from one committer still project to at most one reaction per
  target, preventing duplicate-message count inflation.
- Profile IDs and names are display metadata and never grant reaction
  authority.

There is no reaction application device and the browser does not call the
legacy reaction API.

### Playlists

Owners can delete saved playlists through a signed deletion snapshot and a
strictly newer reference set. Libraries hide the playlist; its stable URL shows
a deleted state. Exact historical snapshots remain readable with their original
public/private access rules. See [playlist deletion](decisions/playlist-deletion.md).

User-created playlists pair wallet-signed immutable snapshots with the pinned
generic `reference@1.0` device. The reference init commitment is the stable
route `/$/playlist/<reference-id>`. Public contents use
`odysee-playlist@1.0`; private contents use an
`odysee-private-playlist@1.0` WeaveMail RSA-OAEP/AES-256-GCM envelope whose
decrypted payload has the same playlist contract. The frontend uses generic signed
writes, `query@1.0/only` discovery, and exact commitment hydration; it does not
call the LBRY `collection_*` API.

- Every message contains a complete ordered snapshot of immutable native IDs
  and/or legacy `<txid>:<nout>` outpoints.
- Every create or save writes a new full snapshot and a
  strictly newer same-owner reference set while keeping the share URL stable.
  Earlier snapshots remain immutable and exactly addressable.
- New and copied playlists default to private. Their title, description,
  thumbnail, tags, languages, profile metadata, and ordered item IDs are
  ciphertext at rest, sealed to the owner's own Gateway Wallet; only that wallet
  can open the snapshots, on any device that authenticates as the owner.
- The reference declares and verifies its playlist owner so private discovery
  is owner-scoped before decryption. A private playlist may be made public by
  advancing the same reference to a plaintext `odysee-playlist@1.0` snapshot.
  That conversion is one-way because prior public history cannot be hidden.
- Readers hydrate and verify every discovered init/set commitment and the
  selected snapshot. The init committer is the authority; foreign writers,
  stale or tied updates, and foreign-owned snapshots are rejected.
- Mutable 40-character claim IDs, names, and URIs are rejected as stored item
  identity; the integration layer resolves browser-side URIs before saving.
- Duplicate physical reads are deduplicated by their returned locator. The playlist
  and its claimed profile must verify under the same committer.
- Queue, Watch Later, and Favorites stay local. A temporary browser draft is
  retained only when a committed save fails so the user can retry without
  losing edits; playlist data is not stored in encrypted user preferences.

Playlist UI retains list, edit/reorder, play, and shuffle; Share appears only
for public playlists. There is no
separate publish or republish step: Save is the committed HyperBEAM write, and
ordinary add/remove actions save automatically. Saved deletion uses the
verified tombstone/reference contract described above. The UI has no
blockchain channel picker, URL-name reservation, bid/stake, pending
confirmation, support/tip, report, or abandon-claim flow.

`ui/util/weavemail.ts` carries the shared WeaveMail 1.0 client primitives,
vendored from permaweb/PermawebOS-Browser. It creates a fresh AES-256-GCM key
for every snapshot and wraps that key with RSA-OAEP/SHA-256 to the owner's
Gateway Wallet, which the browser exports in-session through the
cookie-authenticated `~secret@1.0/export` boundary and holds in memory only.
Encryption and decryption are entirely local: the node receives only the
generic committed ciphertext snapshot and reference messages. There is no
private-playlist or WeaveMail HTTP device, and the browser generates or
persists no key of its own.

### User preferences

Private user settings are cookie-signed immutable
`odysee-preferences@1.0` snapshots whose public fields contain only an
AES-256-GCM envelope. The pinned generic `reference@1.0` init commitment is
the stable preference ID; each update writes a new snapshot and a strictly
newer same-owner set message. Earlier snapshots remain exactly addressable.

- `odysee-preference@1.0` seals and opens preference plaintext with an
  owner-bound key derived inside the authenticated cookie wallet boundary. It
  does not persist snapshots, implement references, or return wallet material.
- Seal/open responses are `no-store, private`. Cookies and plaintext never
  enter a committed preference message or the match index.
- `query@1.0` returns reference locators scoped by the authenticated owner. The
  frontend hydrates and verifies the exact init, set, and selected snapshot
  messages, requires the indexed owner to equal their commitment committer,
  and rejects foreign writers, stale/tied heads, and owner mismatches.
- Native shared preferences retain settings, tags, welcome state, analytics
  sharing choice, and announcement state. They intentionally exclude follows,
  blocked/moderation state, coin-swap data, and local/private collections,
  whose own native or local domains remain authoritative.
- With HyperBEAM configured, the SDK-shaped `preference_get` and
  `preference_set` facade uses this path and does not fall back to legacy wallet
  sync after a native error.
- Startup loads native preferences immediately after the cookie/profile
  authority is verified. A native sync-error Retry repeats this preference
  hydration rather than starting the legacy wallet-sync loop.
- Saving verifies the two exact immutable writes and returns without requiring
  the asynchronous query listener to expose the new reference in the same
  request turn. The newest exact-verified state is retained per owner so a
  second queued save during index lag advances the same reference.

### Subscriptions

Free channel follows are wallet-signed `odysee-subscription@1.0` messages. A deterministic relationship reference binds the verified
subscriber committer to either a native profile ID or a full legacy channel
claim ID.

- Follow, notification-preference update, unfollow, and re-follow are
  append-only contiguous revisions.
- New follows default notifications off across every UI entry point; an
  explicit bell opt-in is preserved.
- Exact query discovers candidate IDs; the frontend hydrates and verifies each
  commitment, committer, and subscriber profile before projection.
- Redux and local persistence provide optimistic UI/cache state only. Account
  load replaces them with the authoritative node projection.
- The browser does not call the legacy subscription endpoint or wallet sync.
- A future one-time legacy import may seed relationships that do not already
  exist. Imported roots carry explicit provenance; all later changes stay on
  HyperBEAM.

Subscriber counts remain a separate derived aggregation and are not part of
this slice.

### In-app notifications

The inbox derives replies to a viewer's native comments and uploads from
bell-enabled native follows using generic queries and exact verified reads.
Read, seen, and dismissed state is a union of encrypted, cookie-signed
`odysee-notification-receipt@1.0` messages. The existing stateless seal/open
boundary protects receipt contents; it owns no notification storage.

See [`aidocs/native-notifications.md`](aidocs/native-notifications.md) for the
receipt contract, lifecycle, limits, and browser validation workflow.

## Static manifest frontend

Production is a static SPA published as an Arweave path manifest and served by
the node's generic `manifest@1.0` hook. Manifest builds use hash routing,
relative assets, and node-safe content types. No production SSR or proxy tier
is part of the product data path.

A manifest pins two signed ANS-104 IDs, the Lua homepage program and its
editorial plan. The browser asks the serving node for this hour and the
previous one. Stock Lua runs on demand against the legacy source device.
A complete result requests storage. Concurrent callers share the execution.
Rows and category routes use the same ordered immutable selections.

Follow the [deployment steps](odysee-frontend/DEPLOY.md) to publish the two
inputs locally or on Arweave before building. See the
[homepage decision](decisions/homepage-compute.md) for request identity,
verification and failure handling.

No node address is built into the manifest: the page talks to the origin that
served it, which also keeps cookie writes same-origin. Opening it with
`?hb-node=<origin>` points that tab at another node.

## Local validation

For the full human-run Chrome matrix, fixtures, failure recovery, and release
sign-off format, use the [master Chrome acceptance kit](docs/chrome-master-acceptance.md).

Devices (`HB_PORT` keeps the test node off the default port):

```sh
rebar3 compile
rebar3 device package
rebar3 device verify
scripts/check-device-packages.escript    # every archive is self-contained
HB_PORT=18951 rebar3 device test         # the devices
HB_PORT=18951 rebar3 eunit-all           # the devices, the stores and the node helpers
HB_CONFIG=config.json rebar3 device local
rebar3 device publish --key wallet.json
```

The build and launcher use HyperBEAM v0.11.1 as published.

Frontend:

```sh
cd odysee-frontend
pnpm run typecheck:tsc
pnpm run check
pnpm run test:native-comment-revisions
pnpm run test:native-message-verification
pnpm run test:hyperbeam-session
pnpm run test:native-comment-controls
pnpm run test:native-reactions
pnpm run test:native-playlists
pnpm run test:native-subscriptions
pnpm run test:native-preferences
pnpm run test:native-notifications
pnpm run test:static-manifest
pnpm run test:manifest-homepage
# Export HOMEPAGE_SCRIPT_ID and HOMEPAGE_PLAN_ID from DEPLOY.md first.
pnpm run build:manifest
```

The cookie-owned browser lifecycle can be exercised against a running node:

```sh
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-comments
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-reactions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-playlists
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-subscriptions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-cookie-preferences
```

See [`RUN_DEMO.md`](RUN_DEMO.md) for the complete node and manifest launch
sequence.

## Current limitations

- Native subscriber counts, moderation delegates, and blocked-word
  settings are not implemented.
- Mutable-name currentness still depends on an external locator; the evidence
  proves content integrity, not canonical-chain freshness.
- Stock nodes return a native upload in full even when the player asks for
  part of a file, so seeking in single-file videos such as WebM is not
  guaranteed. Seeking in new HLS videos uses whole pieces. The original
  container is discarded.
- The legacy playback worker handles one byte range per request. Browser
  codec support determines which media can play.
- The cookie account is local to a node/browser and is not yet a portable or
  recoverable production identity.
- Private-playlist recovery is therefore bounded by the same limit: the
  recipient key is the Gateway Wallet, so private snapshots are recoverable
  exactly where the account is.
- The global per-IP rate limiter counts manifest assets as requests. The demo
  configuration raises the bucket to 10,000 requests/minute because one cold
  SPA load fetches roughly 1,000 assets; production deployments must tune this
  jointly with their static delivery and abuse controls.
- TEE deployment and attestation require infrastructure beyond ordinary local
  development.
- Geographic enforcement requires the accepted upstream
  `blacklist@1.0` expansion to land, a new pinned HyperBEAM revision, and a
  locally installed country MMDB on each enforcing node.

Do not hide these gaps by restoring direct browser calls to legacy services or
by rebuilding a fleet of product-specific devices.
