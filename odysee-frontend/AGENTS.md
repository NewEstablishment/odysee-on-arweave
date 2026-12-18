# Odysee Frontend Component Guide

This directory contains the static Odysee React application. Its product path
is the store-first HyperBEAM node; the manifest build is the production shape.

## Routing contract

- A page's node is the origin that served it (`hyperbeamNodeOrigin()` in
  `ui/util/hyperbeamNode.ts`). No build variable or tag in `index.html`
  names another, and none may be added: a page that names a node stops
  working when that node goes away.
- The address a page is opened with may name another node for that tab:
  `?hb-node=<http(s) origin>`. The tab keeps it in `sessionStorage`, never
  in `localStorage`, so it survives navigation and a reload and is no
  default for another tab; `?hb-node=/` forgets it. It is the only input
  that changes the node. A node on another origin serves its reads and
  stores its writes: requests carry no credentials.
- `ODYSEE_HYPERBEAM_NODE_API` and `HYPERBEAM_BASE_URL` are read by the dev
  server, the web server and the build scripts only. Those servers forward
  what the page sends to a node (`web/src/hyperbeamNodeForward.js`); the
  build never compiles either value into a bundle and
  `build/check-static-manifest.mjs` fails if one is in an emitted file.
- There is no browser-selectable Legacy/HyperBEAM mode.
- `ui/lbry.ts` remains the SDK-shaped facade used by Redux and components.
- `ui/util/hyperbeam.ts` owns node requests, response parsing, immutable
  hydration, and SDK-compatible normalization.
- Product data must not bypass HyperBEAM to call Commentron, Lbryio, the SDK
  proxy, Odysee APIs, search/recommendation services, geo, legal, or blocklist
  services.
- `ui/util/hyperbeamFetchGuard.ts` is installed before the app and blocks
  remaining legacy-host browser requests in HyperBEAM mode. Its host list must
  be built from the same production config values used by the SDK facade,
  including both SDK proxy URLs.
- Legacy-only SDK methods fail before transport in HyperBEAM mode. Sockety,
  Odysee livestream APIs/signaling/WHIP, and the short-URL service are
  unavailable until native contracts exist; they must not become silent
  browser fallbacks.

Legacy services may still source historical bytes behind backend stores. That
does not authorize a direct browser fallback.

Text and list discovery use `search-index@1.0` through `ui/util/hyperbeam.ts`.
`ui/util/hyperbeamSearch.ts` maps product options to text, mode, stringified
`where`, sort and limit. Keep the cursor and time bounds with that selection.
Surface failed loads and hydrate ordered immutable locators separately.
The homepage uses the pinned computation described below. Native and legacy
uploads share the `channel` predicate. Exact query enumeration remains for
owner library and account summaries. See [page search](docs/search-page.md).
Discovery pagination must survive missing hydrated records: preserve explicit
`has_more` and the completed discovery page through Redux and scroll handling.
Following resets list state when followed channel IDs change. See
`../docs/following-feed-acceptance.md` for controlled versus live acceptance.

Keep `/$/discover` mounted without tag or moderator prerequisites. Existing
links use its query parameters for generic search filters; named
categories use `/$/<category-name>` alongside it.

## Static manifest

`pnpm run build:manifest` is the production build contract:

- publish the two ANS-104 inputs and export `HOMEPAGE_SCRIPT_ID` and
  `HOMEPAGE_PLAN_ID` from the same publication as described in `DEPLOY.md`
- resolve both hours through the serving node, verify the signed hashpath
  and response bytes and hydrate the immutable selections in order
- hash routing;
- relative asset paths;
- filenames and paths accepted by the node manifest handler;
- JSON-like assets stored opaquely so the node does not parse them as message
  fields;
- use the serving origin without embedding a node address.

The built SPA is published with `pnpm run publish:manifest` and served through
the node's generic `manifest@1.0` request hook. Production does not require the
repository's SSR server. It serves meta tags and forwards device paths to the
node unchanged; it is not a second product-data architecture.

`DEPLOY.md` covers publishing the inputs and frontend locally or on Arweave.

## Identity and account UI

- Shared native read caches must evict unavailable (`null`/`undefined`) evidence
  and rejected reads. Do not turn a transient verification failure into cached
  denial or grant authority from stale display metadata. Preserve in-flight
  deduplication and cache valid empty query results. Offline retry must re-read
  owner/reference evidence without a page reload or TTL wait.

- `ui/util/walletSigner.ts` owns native write transport, as in
  `../decisions/wallet-signers.md` and `../decisions/self-custody.md`.
  Test with `pnpm run test:native-write` and
  `pnpm run test:native-wallet-signers` on the isolated setup in
  `../docs/wallet-validation.md`.
- An account is a wallet: the PermawebOS extension, Wander, or the
  PermawebOS web wallet (`util/webWallet.ts`, `component/webWalletHost`).
  There is no Gateway Wallet. Verify the exact profile owner against the
  wallet's active address on login and recovery; another active address is
  an account switch.
- Store only a profile and the wallet choice. An account saved without a
  wallet is forgotten. Sign out keeps the hint.
- Do not reintroduce email, password, verified-email, Odysee-token, or LBRY
  channel-signature gates for native writes.

## Legacy account migration

See [the decision](../decisions/legacy-migration.md).

- `ui/util/legacyWallet.ts` is the only module that calls the legacy API
  (`POST sync/get`, `POST <proxy>?m=channel_list`; the fetch guard lets
  through exactly these, `legacyMigrationRequest`). The token goes in the
  body or a header, never a URL. No node holds or exports a user's key.
- A channel key is kept only when the node's claim for that channel holds
  its public key. Keys are certificate PEMs or the account's `m/2/<n>`
  children; `channel_list` only names claims.
- A legacy channel is an account: its owner is the base64url SHA-256 of its
  claim's compressed key, as for any type-3 signer (`ownerAddress`).
  `fetchNativeChannel` reads a 40-hex ID as a claim.
- Its profile edits are a `reference@1.0` pinned to the claim
  (`legacyProfileReferenceKeys`) whose value is a profile item; only the one
  the claim's key signed counts. `fetchNativeChannel` and
  `lbryClaimWithChannel` show it; images it leaves empty are the claim's.
- `component/legacyMigration` asks once per load when the browser has a
  legacy session and the page knows no wallet of the user's, signed in or
  saved at sign-out (`offerLegacyMigration`). It imports with the wallet's `importKey`, signs in with
  `recoverHyperbeamAccount(choice, profile)`, and offers the kit
  (`util/recoveryKit.ts`). Without an extension that imports keys, it
  imports through the embedded web wallet (`legacyKeyImporter`).
- `tools/recovery-kit-email.mjs` writes the welcome email as an .eml and
  never sends it.

Browser run (ports 19650 to 19652; stop all three afterwards). The spec
leaves a profile edit on the node, so each run takes a new fixture:

```sh
F=$PWD/../_build/legacy-fixture.json
node tests/scripts/legacy-standin.mjs fixture $F --password 'migrate me'
(cd .. && LEGACY_FIXTURE=$F scripts/legacy-node.sh start "$PWD" 19650)
node tests/scripts/legacy-standin.mjs serve $F --port 19651 --origin http://localhost:19652 &
WEB_SERVER_PORT=19652 HYPERBEAM_BASE_URL=http://127.0.0.1:19650 \
  LBRY_API_URL=http://127.0.0.1:19651 LBRY_WEB_API=http://127.0.0.1:19651 pnpm dev &
BASE_URL=http://localhost:19652 LEGACY_STANDIN_FIXTURE=$F LEGACY_STANDIN_URL=http://127.0.0.1:19651 \
  pnpm exec playwright test --project=chromium tests/specs/legacyMigration
(cd .. && scripts/legacy-node.sh stop "$PWD" 19650)
```

By hand, open http://localhost:19652 with the cookie `auth_token` set to the
fixture's `token` (path `/`), and a wallet whose `window.permawebConnect`
has `importKey`. The wallet password is the fixture's `password`.

## Reads, playback, and hydration

A native channel is a stock `reference@1.0` whose value is a signed profile
item (`type: channel`, the handle, and the display name, bio and avatar/banner
IDs). The init's ID is the channel's ID, and the init's signer owns it: every
channel check compares the init's committer. A profile edit writes a new item
with the same handle and sets the reference. Do not route edits to legacy
channel updates or modify Google authentication for this feature.

Read every unit by its ID with `hyperbeamReadUrl` (`ui/util/hyperbeamRead.ts`):
`GET /<ID>` on the node serving the page under `/<ManifestID>/` and on a node
named by `?hb-node=`, and `~cache@1.0/read?read=<ID>` only at the origin root
of the node serving the page (a name host, or a development or web server,
where `GET /<ID>` is the page) and in the web server's own reads. A store path
that is not an ID, such as the claim table's, uses `hyperbeamStoreReadPath`.
For page-written records, including references, request `application/ans104`.
Verify the signature, requested ID and owner in `nativeMessageVerification.ts`.
Both signers encode structured fields as JSON text in the item. Use signed
fields only and reject any record containing an unresolved AO link.
Every message is read the same way: one read by its ID, in the node's own
reply form, then a branch on the commitment device its `signature-input`
names (`resolveImmutableClaimById`). A message committed by `lbry@1.0` is an
LBRY transaction, held to that codec's rule: its `raw` part hashes to the ID.
A cache read replaces that commitment with the node's own httpsig, so a
multipart reply with no other device is held to the same rule. Every other
message goes to `verifyNativeMessage`, reading through the same URL; one it
cannot check shows unverified, unless it claims to be an Odysee record (a
schema, a reference, an upload or channel item). A 40-digit hex string is a
claim ID and reads the claim table, `~lbry@1.0/claims/<claim-id>`;
descriptors and blobs are read by the SHA-256 of their SHA-384. Media URLs
are read URLs of the data's ID. Names resolve through exact
`~search-index@1.0` filters; the URI's claim ID decides.
`ui/util/lbryUnits.ts` checks the TxID, decodes the claim and verifies its
channel signature against the channel's own transaction. Any other message
shows by its own fields: a `title` or `name`, else its ID, and its data by
content type (image, media, text, PDF), else an ID card with a download
link. A reference shows its head the same way.

- Preserve immutable IDs through Redux and navigation.
- Normalize native channels into SDK-compatible channel claims at this
  boundary. Bind friendly channel URIs to the full 43-character channel ID
  and do not spread raw HTTP or codec fields into Redux claim state.
- A bare `lbry://<name>` resolves with one search for `claim-name` or
  `name`: an upload item shows the head of the `reference@1.0` that names
  it, else the LBRY claim holding the name at its current output.
- An upload item names its file by `data-id` only; the page reads it by
  that ID and never stores a node path in the item.
- Legacy playback and downloads require control by `web/src/legacy-playback.ts`.
  Keep whole-object reads in `ui/util/lbryUnits.ts` and verify the selected
  output, descriptor and each blob before releasing plaintext. Only the
  worker handles ranges. See [legacy playback](../decisions/legacy-playback.md).
  Native uploads keep their immutable data IDs.
- Mutable reads send `cache-control: no-store, no-cache`.
- Response parsing must preserve HyperBEAM header/multipart fields and exact
  commitment identity.
- Native channel, upload, and moderation flows must not call legacy
  `channel_sign`, reward-address, or livestream-status endpoints.
- In HyperBEAM mode, `channel_sign` must fail before SDK transport, and the
  legacy SDK proxy host remains blocked by the fetch guard as defense-in-depth.
  Do not make native pages sign merely to populate legacy livestream metrics.

## Uploads and thumbnails

- The account's wallet signs the HLS playlist and record, and the video
  pieces, a batch at a time, tagged `channel-id` and `hls-key` so a retried
  upload reuses stored pieces. Keep node addresses out of the playlist. See
  `../decisions/hls-video.md`.
- Preserve the single-file write for inputs that cannot be fragmented.
  Check the whole playlist and each piece before playback or download.
- Store each signed item once on the node (`STORE_ITEM_PATH`, or
  `STORE_VIDEO_PATH` for a binary body). Verify the receipt against the signed
  item ID. Only 408, 425, 429 and 5xx are retried. Then the wallet dispatches
  the action's items as one ANS-104 bundle; a failed dispatch is a toast, not
  a failed write. Video bytes, pieces and video thumbnails
  (`storeVideoItems`) stay on the node and are never dispatched.
- After the data write, sign an ANS-110 item with the metadata (for MP4 the
  item is the playlist) and a stock `reference@1.0` init naming it. The
  init's ID is the upload's claim ID. See `ui/util/nativeUploads.ts`.
- The uploads page queries the owner's references rather than `claim_list`.
- An edit is a full metadata item and a set; preserve explicit empty
  strings/lists and tags/languages. A delete sets a tombstone.
- Resolve heads in `ui/util/nativeReferences.ts` with the device's
  ordering: newest set timestamp, ties to the first in discovery order.
  Any item ID of an upload shows its head; a search hit shows once.
  Tombstones hide discovery, not immutable items or media bytes.
- The candidate node indexes upload items. Sign `media`, `nsfw` and one
  `Topic:<tag>` and `Language:<code>` key per tag and language as
  specified in [the upload contract](../docs/search-index.md#what-the-page-writes).
- Do not run legacy TUS token, transcode, transmux, optimizer, bitrate, or file
  size gates for a raw node upload.
- Do not persist `File`, pipeline-item, or remote-upload transient state.
- Thumbnail bytes use the same generic committed-ID write path. Do not require
  a server-held cache-writer key or an SSR thumbnail bridge in this
  architecture.
- Node, loopback, private-network, relative, `data:`, and `blob:` image sources
  must bypass external thumbnail optimizers. Preserve the configured node
  scheme when rendering these URLs.
- A HyperBEAM manifest must render remote historical thumbnails directly and
  unwrap inherited `thumbnails.odycdn.com` URLs to their original source.
  Built-in placeholders and wallpaper assets must use manifest-local files.
- The page carries no third-party telemetry, analytics or error reporting.
  View counts go to the node's `~views@1.0` device.
- HyperBEAM mode must not poll the Odysee Web2 degraded-performance status
  endpoint; node health is the relevant availability boundary.

## Comments

`ui/comments.ts` is native-only. It must not call Commentron or the LBRY API.

- A root or reply is a signed item and a stock `reference@1.0` init naming
  it; the init's ID is the comment's ID. Discover items through stock
  `query@1.0/only` and each item's reference by `reference-value`.
- Hydrate each returned immutable ID and verify its exact commitment.
- Derive authority from the reference's authority, never claimed
  channel/profile fields.
- Display the author's channel only if the same committer owns it.
- An edit is a new item in the same place and a set; an author delete sets
  the reference to a tombstone. See `ui/util/nativeComments.ts`.
- Store comment text in `body`.
- Select the head with `ui/util/nativeReferences.ts`; a deleted comment cannot
  be edited again.
- Build hierarchy, counts, sorting, pagination, and projection in the
  integration layer, not in generic query.
- Never pass a native channel ID to the LBRY URI parser.

## Reactions

- A video or comment like/dislike is a stock `reference@1.0` per reactor and
  target (`ui/util/nativeReactions.ts`): an `odysee-reaction@1.0` item
  (`reaction` `like`, `dislike` or `none`) and an init that names it and
  carries `reference-type: odysee-reaction`, `target` and `subject`. A switch
  or a clear writes a new item and a `set`; a clear is a set to a `none` item.
- Discover the inits by those keys through stock `query@1.0/only`, keep those
  whose authority is their own signer, and take each head and its item from
  `nativeReferences.ts`. The item must be signed by that authority and name the
  init's target and subject.
- Count one current state per signer and target; of one signer's several inits
  (two first reactions at once) follow the newest head.
- Key Redux "my reaction" state by the active native profile so identity
  changes cannot inherit another account's UI state.
- Never use claimed profile fields as authority and never call the legacy
  reaction API or a custom reaction device.

Creator hide, pin and heart are one stock `reference@1.0` per content owner and
content (`ui/util/nativeCommentControls.ts`): an `odysee-comment-control@1.0`
item of type `comment-controls` whose JSON body lists the `hidden`, `pinned`
and `hearted` comment IDs, and an init carrying
`reference-type: odysee-comment-controls` and `target`. Channel blocks are one
such reference per owner (type `comment-blocks`, init key `content-owner`),
each block until an optional `expires-at`. Every change writes the new list and
a `set`. Only the content's committer's reference counts. Moderation delegates
and blocked-word settings remain unsupported; fail explicitly instead of
falling back to legacy services.

Creator Hide/Unhide uses the owner's `hidden` list, not author deletion. The owner-only Hidden comments review panel uses a separate local
list so suppressed bodies do not enter the public Redux thread. Include hidden
replies in review; suppress descendants of hidden parents in public lists and
logical comment links. Exact historical message reads remain unchanged.

## Playlists

- Public playlists are generic `odysee-playlist@1.0` messages and private
  playlists are generic `odysee-private-playlist@1.0` ciphertext messages,
  both written through the selected signer; do not call
  `collection_*` or add a playlist write device.
- Store the complete ordered item list in every snapshot, each item a stable
  ID: a native reference ID or a legacy claim ID, never a name or URI.
- The pinned external `reference@1.0` init commitment is the stable public
  playlist ID. Every later save writes a new full snapshot and then a strictly newer
  same-owner reference set; it never mutates an earlier snapshot.
- Hydrate and verify every init, set, and selected snapshot. Bind authority to
  the init committer, never profile fields or query order. Reject foreign
  writers, stale or tied updates, and foreign-owned snapshots.
- Queue, Watch Later, Favorites, and failed-save recovery drafts remain local.
  Creating, editing, adding to, or removing from a user playlist commits
  automatically; do not expose a separate publish or republish action. Deletion
  uses an owner-signed metadata-free tombstone and same-owner reference set;
  see `../decisions/playlist-deletion.md`. Preserve exact historical reads.
- New and copied playlists default private. `ui/util/weavemail.ts` carries the
  shared WeaveMail 1.0 client primitives (vendored from PermawebOS-Browser; do
  not reimplement them). The recipient is the account's public key
  (`getActivePublicKey`), and the wallet's `decrypt` opens the content key:
  RSA-OAEP with PermawebOS's page label, plain RSA-OAEP for Wander, or
  ECIES-secp256k1 for a secp256k1 account (`key-wrap` names it). Do not
  call or add a private-playlist or WeaveMail HTTP device, and do not generate
  or hold browser keys. Verify the exact ciphertext commitment and owner
  before local decryption; never expose plaintext, content keys, or wallet
  material in committed messages.
- Making a private playlist public writes a plaintext public snapshot and
  advances the same stable reference. Require explicit irreversible
  confirmation and never offer public-to-private.
- Direct edit links must hydrate and resolve the private playlist's item set
  before enabling Save; visiting the view page first must never be required.
- Preserve Redux collection shape and playback order at the integration
  boundary. The playlist UI must not expose channel selection, URL names,
  bids, balances, confirmations, supports, reports, or abandon-claim flows.

## Subscriptions

- An account's free follows are one stock `reference@1.0`
  (`ui/util/nativeSubscriptions.ts`): an `odysee-subscription@1.0` item of type
  `follows` whose JSON body lists each followed channel (a stable native
  profile ID or full legacy channel claim ID) with its bell, and an init
  carrying `reference-type: odysee-follows` and the account's `profile-id`. Do
  not call the legacy `subscription` API, wallet sync, or add a subscription
  device.
- Follow, bell change, unfollow and re-follow each write the whole new list
  and a `set`. Only the reference whose init the active account's owner signed
  counts; its head comes from `nativeReferences.ts`.
- A new follow defaults notifications off unless the user explicitly enables
  the bell; omitted preferences must behave the same from every UI entry point.
  A follow with the bell on keeps `enabled-at`, the time it went on.
- Redux and persisted subscription arrays are optimistic caches only. Replace
  them with the verified node projection on account load/change.
- Paid creator memberships are not free follows and are outside this contract.

## User preferences

- `Lbry.preference_get` and `Lbry.preference_set` stay SDK-shaped, but a
  configured HyperBEAM node routes them through `ui/util/hyperbeam.ts`. Do not
  fall back to the legacy daemon after a native request fails.
- Persist an immutable encrypted `odysee-preferences@1.0` snapshot through the
  generic message commit, then move its generic `reference@1.0` head
  with a strictly newer same-owner set message.
- Discover only reference locators through `query@1.0`; hydrate and verify the
  exact init, set, and snapshot messages. Reference discovery includes the
  authenticated owner as an indexed selector, and every hydrated reference
  must bind that claimed owner to its verified committer. Authority comes from
  commitment committers, never local profile metadata or query order. Fail
  closed on foreign writers, foreign-owned snapshots, stale updates, and
  conflicting timestamp ties.
- Encrypt and decrypt in the browser exactly as private playlists do: a
  WeaveMail envelope sealed to the account's public key and opened by its
  wallet. Plaintext never reaches the node; plaintext and wallet keys never
  appear in public messages or browser storage.
- The native shared blob includes settings, tags, welcome state, and
  announcement state. Exclude subscriptions/follows,
  blocked/moderation state, coin-swap state, and private/local collections so
  their authoritative domains cannot be overwritten during hydration.
- During startup, restore a native user only after the wallet's active address
  and the exact profile owner match, then hydrate shared preferences. Native Retry repeats
  this preference read and never starts the legacy sync loop.
- Exact snapshot/reference readback acknowledges a preference save. Do not make
  a successful write depend on the query listener indexing it synchronously.
  Retain the newest exact-verified state per authenticated owner so a queued
  save during index lag advances the same reference rather than forking a
  second init or restoring a stale snapshot.

## Notifications

- Derive the inbox from exact-verified native comments, uploads, and the
  current follow list's bell-enabled native channels, each from its
  `enabled-at`. Self activity and suppressed comments do not notify.
- Receipt IDs use the logical comment reference or immutable upload ID.
- Seen, read, and dismiss actions append encrypted
  `odysee-notification-receipt@1.0` messages through the generic wallet-signed
  write, encrypted in the browser as preferences are; no notification
  device or notification fields in the shared preference blob.
- Verify and decrypt exact receipt readback before acknowledging. Merge
  receipt batches by union, retain acknowledged writes through index lag, and
  clear private state on account changes.
- The app polls while visible and on focus. Browser push, email, and legacy
  notification import are outside this contract.
- Run `test:native-notifications` and the browser test
  `test:native-stock-notifications`; its Vite/node setup is documented in
  `../aidocs/native-notifications.md`.

## Playback views

- Use `ui/util/views.ts` for one bodyless POST after 30 seconds of active
  playback. The stock node resolves the peer and supplies the user agent.
- Read batches of up to 100 totals from `views@1.0/view-count`.
  The device adds the frozen baseline. Keep all view requests on the
  node, send legacy claim IDs in lowercase and preserve native ID case.
- Views must never affect identity, verification, ordering or access.

## Publish and route guards

- Entering the upload/create or metadata-edit wizard clears previous playback;
  its floating viewer must not cover Next/Update controls.

- A configured HyperBEAM node enables native upload routes even without a
  legacy verified-email account.
- The upload route, header actions, form validation, and publish payload must
  all use the same `hyperbeamUploadEnabled()` decision.
- The publish URL shows the node origin in HyperBEAM mode.
- The no-user/account nag must not block the manifest-native account flow.

## Validation

Run after changing the frontend integration:

```sh
pnpm run typecheck:tsc
pnpm run check
pnpm run test:native-write
pnpm run test:native-comments
pnpm run test:native-message-verification
pnpm run test:hyperbeam-session
pnpm run test:native-comment-controls
pnpm run test:native-reactions
pnpm run test:native-playlists
pnpm run test:native-subscriptions
pnpm run test:native-preferences
pnpm run test:native-notifications
pnpm run test:manifest-homepage
pnpm run test:static-manifest
pnpm run test:legacy-migration
pnpm run build:manifest
```

Against a running node, with real test keys (`TEST_WALLET_KIND=secp256k1`
for a type-3 account):

```sh
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-write
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-comments
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-reactions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-playlists
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-subscriptions
HYPERBEAM_BASE_URL=http://127.0.0.1:18801 pnpm run test:native-stock-preferences
```

Verify that the manifest loads, signup signs with the wallet and the HLS upload
resolves and plays. For video, run `node tests/e2e/candidate.mjs <URL> --video`.
Check that comments, playlists and subscriptions render after reload and no
normal-flow request reaches a legacy host.

## Current limitations

- Historical views require the operator to mount the snapshot.
- Native subscriber counts, moderation delegates, and blocked-word settings
  are not implemented.
- Concurrent edits are not merged; the newest set wins.
- The legacy playback worker supports a single byte range per request.
- HLS downloads contain the original encoded streams in a new fMP4 container.
- Recovery is the wallet's: the page holds no key. The migration and the
  recovery kit in `../decisions/self-custody.md` are not in this page yet.

Update this guide whenever the manifest, account, upload, comment, playback,
analytics, or browser-routing contract changes.
