# Architecture

[Stock deployment](../decisions/store-devices.md#stock-v0111-supersedes-the-adapter-deployment)
supersedes the source store stack described below. Legacy keys now use
`~odysee-store@1.0`. Read exact AO IDs with `~cache@1.0/read`.

Odysee on HyperBEAM: the Odysee video platform (built on the LBRY blockchain)
implemented on AO-Core, such that **any standard HyperBEAM node can help
serve Odysee trustlessly**. Legacy Odysee infrastructure (SDK proxy, blob
CDNs, comment server) remains the origin of raw bytes, but every fact served
to a client is re-derived from those bytes and carried as a content-addressed
commitment that any peer node can re-verify without trusting the node that
served it. The browser trusts the manifest code and its delivery. For
historical playback that code independently verifies the selected output
and media bytes, including when the data node differs from the app host.

Companion documents: [lbry-data-model.md](lbry-data-model.md) (the byte-level
verification recipes), [data-sourcing.md](data-sourcing.md) (legacy endpoints
and per-store trust classification), [node-operators.md](node-operators.md)
(configuration recipes), [content-restrictions.md](content-restrictions.md)
(node content-policy enforcement and offline country resolution).

## AO-Core in brief

The minimum HyperBEAM background needed to read these documents:

- **Messages** are maps with binary keys (`<<"claim-id">>`), resolved key-by-key
  by **devices** (Erlang modules named `name@version`). A message without a
  `device` key resolves through the base `message@1.0` device, which simply
  returns stored values.
- **HTTP is the API.** `GET /<ID>` reads a message from the node's stores.
  `GET /<ID>/key` reads one key. Multi-segment paths resolve stepwise; an
  ID-rooted path with no device involvement short-circuits to a direct store
  read, and `/~cache@1.0/read` exposes arbitrary store paths. Responses are
  encoded with the `httpsig@1.0` codec: message keys become HTTP headers or
  multipart body parts, and commitments travel in RFC-9421 `signature` /
  `signature-input` headers — so a plain HTTP response is a verifiable message.
- **Commitments** live in a message's `commitments` map:
  `CommitmentID => CommitmentMsg`. Each commitment names its
  `commitment-device`; `commit` and `verify` on any message dispatch to that
  device. A message's ID is derived from its commitments, so ID and
  verification share one mechanism.
- **Stores** are ordered lists of backends implementing the `hb_store`
  behaviour (`read`, `write`, `resolve`, `type`, `list`, …). Reads try each
  store in list order; the first success wins; `{error, not_found}` falls
  through. A store may return a fully-formed message map from a single
  `read/3`, which is how remote-API-backed stores materialize whole messages
  in one call.

## The three layers

### 1. `lbry@1.0` — the commitment and codec device

A single custom device implements the entire LBRY verification surface. It is
a *commitment device*: it never serves application endpoints, it only proves
things. Every piece of LBRY-derived data in the system is an ordinary
`message@1.0` map (readable via `GET /<ID>/key` with zero custom code) whose
commitments carry `commitment-device => <<"lbry@1.0">>`.

Commitment kinds are dispatched on the commitment's `evidence` field:

| `evidence` | evidence message contains | proof |
|---|---|---|
| `transaction` | raw LBRY transaction bytes | txid = reverse(sha256d(raw)) |
| `claim` | raw tx + parsed claim output | claim-id derivation from the claim script |
| `channel` | as `claim`, + `channel-id`, `public-key` | claim proof + key extraction from raw protobuf |
| `stream` | as `claim`, + `sd-hash` | claim proof + sd-hash extraction from raw protobuf |
| `descriptor` | raw stream-descriptor JSON blob | sha384(bytes) = sd-hash + structural parse |
| `blob` | raw encrypted blob bytes | sha384(bytes) = blob-hash |
| `attestation` | (rides on claim/stream evidence) | secp256k1 channel-signature verification |

The full commitment map layout, native-ID byte recipes, and anti-forgery rules
are specified in [lbry-data-model.md](lbry-data-model.md). Two properties fall
out of the single-device design: node operators pin exactly one
`trusted-devices` entry, and multiple commitment kinds coexist on one evidence
message under a single `commitment-device` (a stream claim typically carries a
stream commitment and an attestation commitment), keeping message-ID
computation well-defined.

Commitments are **content-addressed**: the commitment's `signature` is the
native LBRY identifier itself (base64url of the outpoint/txid/hash bytes), not
a signature by any wallet. No node vouches for the data; the data vouches for
itself, and `verify` re-runs the byte recipe from the committed raw bytes.

### 2. Read-only source device

The [store device](../decisions/store-devices.md) classifies historical
keys and returns committed evidence. It checks raw transactions by txid,
parses the selected claim output and verifies descriptors and encrypted
blobs by SHA-384. See [data sourcing](data-sourcing.md) for trust limits.
Stock HyperBEAM supplies the store stack and match index.

### 3. The UI

The Odysee web application is a fully static SPA, uploaded as an Arweave path
manifest and served by any HyperBEAM node via the `manifest@1.0` device:
`GET /<ManifestID>` serves the index page, `GET /<ManifestID>/assets/app.js`
serves assets, and the default `manifest-404: fallback` behaviour provides SPA
client-side routing. No web server, proxy, or SSR tier exists.

The UI talks to nodes over two channels:

- **Reads** use `GET /~cache@1.0/read` for exact native IDs on plain and
  named hosts and `/~odysee-store@1.0/` for legacy data. The manifest worker
  independently verifies the stream record, descriptor and blobs for the
  selected outpoint.
- **Writes** use the [selected signer](../decisions/wallet-signers.md) for
  Gateway Wallet commits or locally signed ANS-104 items.

The browser never uses the legacy SDK proxy as a product backend. In
HyperBEAM mode, every legacy-only SDK method fails at the SDK facade before
transport, and the fetch boundary blocks both configured proxy URLs as a
second guard. Sockety, Odysee livestream APIs, WHIP publishing, OME viewer
signaling, and the short-URL service are unavailable until native message
contracts exist.

## Node roles

**Seed nodes** run this repository as a rebar3 application on top of the
HyperBEAM dependency with `odysee-store@1.0` and `lbry@1.0`.
Only source nodes speak to the SDK proxy or blob CDNs. Their output is ordinary
committed messages in an ordinary HyperBEAM cache, served over the standard
HTTP surface.

**Serving nodes** run stock HyperBEAM with two configuration entries: a
`trusted-devices` pin for `lbry@1.0` (or a `trusted-device-signers` entry
naming the publisher's address), and one or more `hb_store_remote_node`
entries pointed at seed peers. They replicate evidence messages from seeds via
`/~cache@1.0/read`, verify them through `lbry@1.0`, cache locally, and serve
clients requesting those IDs. Fresh historical lookups and playback also
require the source device.
Config recipes for both roles: [node-operators.md](node-operators.md).

**TEE routing nodes.** Serving nodes can terminate TLS inside an attested
trusted-execution environment. Routing nodes direct client traffic across
the attested mesh. A trusted manifest matters because a compromised app
host could replace the browser verifier itself.

## Trust model

Legacy SDK/CDN endpoints are **untrusted locators and transports**. The SDK
proxy may lie about which claim a name resolves to or which outpoint is
current — that is a liveness/currentness concern, not an integrity one
(see the ClaimTrie gap in [lbry-data-model.md](lbry-data-model.md#known-gaps)).
It cannot forge content: every fact in an evidence message is re-derived from
committed raw bytes (raw transaction, raw claim protobuf, raw blob), and the
channel public key is always extracted from the raw channel claim — never
taken from SDK JSON.

Commitments carry no node signature. Consequences:

- Any node can serve any evidence message; there is nothing to impersonate.
- On HyperBEAM v0.11.1, `hb_message:verify(Msg)` selects all commitments
  by default, including those without a committer. Each recipe sees only
  its own commitment. The source store also checks the [whole evidence
  message](lbry-data-model.md#anti-forgery-rules) before caching it.

Nodes verify source evidence at two points. The manifest worker also
checks the bytes it receives for legacy playback.

1. **At construction** (seed nodes): the stores verify raw bytes before any
   message exists, so a seed's cache contains only self-consistent evidence.
2. **On the remote-read path** (serving nodes): `hb_store_remote_node` strips
   the peer's transport commitment and narrows the message to committed keys,
   but does not itself run cryptography. Operators close the gap by enabling
   `paranoid-verify` (re-verifies on every cache read/write) or by verifying
   explicitly after replication, so a malicious seed cannot seed a serving
   node's cache with forgeries. Because verification dispatches through
   `commitment-device`, the pinned `lbry@1.0` archive is what does the work.

Both points protect node caches and peers from each other. The commitment
layer is what lets an operator trust a peer's bytes without trusting the peer;
the TEE layer is what lets an end user trust a serving node.

## Content-policy boundary

Stock HyperBEAM v0.11.1 provides a `blacklist@1.0` request hook that checks
message IDs. The [content policy design](content-restrictions.md) also calls
for a response hook and geographic rules. These require upstream support.
The browser renders the node's decisions and never determines viewer location.

### The bare-claim-id caveat (`?IS_ID`)

`GET /<ID>` short-circuits to a store read only when the first path segment
satisfies HyperBEAM's `?IS_ID` macro, which accepts binaries of byte size
42, 43 (base64url IDs), or 32 (native hashes). A bare 40-hex LBRY claim ID is
none of these, so `GET /9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49` does not
trigger single-ID resolution on a stock node.

Use `GET /~odysee-store@1.0/read?read=odysee/claim-id/<40hex>` to reach
the source device.

## Writes

Native profile metadata uses contiguous owner-signed full revisions rooted in
the existing profile ID; friendly channel routes project current metadata and
exact historical reads do not advance. See
[profile revisions](../decisions/native-profile-revisions.md). This does not
change authentication or Google-account linking.

The [wallet signer](../decisions/wallet-signers.md) owns write transport.

1. Gateway signup calls `GET /~secret@1.0/generate?persist=client`. The browser
   returns both Secure, HttpOnly cookies on same-origin requests. The key is
   available to the node during signing and stays in the browser across node
   restarts. The request pipeline uses only kernel hooks.
   The client posts `{"payload": <message>}` to
   `/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store`.
   Only the subject is signed. The cache directive forces fresh execution
   for each wallet and stores the result in the primary indexed store.
   The subject commitment key identifies the write. Files use a multipart
   subject and a final `/id&committers=all` stage.
2. Browser accounts send signed ANS-104 items without cookies. Check the
   active address, signer, signature, target, payload and tags before
   sending the original bytes. The node's `/~bundler@1.0/item` stores and
   queues wallet-signed metadata. Store video and disposable-key thumbnails
   on the serving node through the [stock ANS-104 codec](../decisions/hls-video.md#where-the-signed-items-go).
   Validate each receipt against the locally computed ID. All writes use the [kernel's default stores
   and match index](../decisions/stock-writes.md#default-stores-on-the-merged-candidate).
3. Readers discover writes via `~query@1.0`'s exact-match index —
   `POST /~query@1.0/only` with equality selectors (schema, type, target,
   author) returns matching message paths — and hydrate them with exact
   immutable reads. Query selectors contain only committed application fields.
   If older writes produced multiple locators for one semantic message,
   deduplication preserves discovery order but prefers a locator whose exact
   named commitment verifies.
4. Native account ownership is the verified committer established by the
   selected wallet. Claimed profile/channel fields are display
   metadata only. Product projections such as comment revisions, reactions,
   and subscriptions accept only contiguous same-committer chains. Public
   playlist content is an independently addressable immutable full snapshot;
   the pinned generic `reference@1.0` init commitment supplies its stable route
   and same-owner set messages select later snapshots.
   Historical LBRY ownership remains governed by its separately verified
   source evidence.

   The browser keeps only an active/saved profile hint. At authentication it
   asks the signer for the owner, exact-hydrates candidate channel
   profiles, and creates a native Redux user only for a same-committer match.
   Encrypted preference hydration follows that verification for Gateway users.

Free channel subscriptions use `odysee-subscription@1.0`. A deterministic
`subscription-ref` combines the verified subscriber committer with a stable
channel reference (`native:<profile-id>` or `lbry:<full-channel-claim-id>`).
Follow, notification-preference, unfollow, and re-follow events revise that
same relationship. A future migration may seed missing roots from a one-time
legacy export, but imported roots must carry explicit provenance and normal
browser operation never reads or writes the legacy subscription service.
5. Peers replicate write traffic the same way they replicate evidence: via
   `hb_store_remote_node` against nodes that accepted the writes.

As with reads, authenticity checks are a *between-node* concern: a replicating
peer re-filters query results against their selectors, verifies each exact
commitment, and derives native ownership from that commitment's committer
before caching a write. `~query@1.0` remains a dumb locator index rather than
an authority. The end user trusts the TEE-terminated serving node rather than
verifying in the browser.

Use `/~cache@1.0/read?read=<ID>` for immutable reads on both host forms.
A bare ID can select the site manifest on a name host. To verify a reference
init or set, select its exact commitment and send the record as the explicit
subject of `POST /~message@1.0/verify`. Calling `/verify` on the reference
itself follows the reference to its current value.

Comments, reactions, and subscriptions model changes as contiguous append-only
revisions. Playlists separate identity from content: each save writes an
immutable full public `odysee-playlist@1.0` snapshot or private
`odysee-private-playlist@1.0` ciphertext snapshot, while the pinned external
`reference@1.0` device supplies the stable public identity. Its init commitment
is the playlist ID; later same-authority set messages point to new snapshots
without mutating earlier content. Creating and editing user playlists therefore
has no separate publish lifecycle: Save commits automatically. Readers hydrate and verify every candidate,
derive authority from the init committer, and select only a strictly newer
unambiguous set. Query order is never authority.

New and copied playlists use private snapshots by default. The browser uses the
shared WeaveMail 1.0 client primitives (vendored from PermawebOS-Browser): a
fresh AES-256-GCM key per snapshot, wrapped with RSA-OAEP/SHA-256 to the
owner's own Gateway Wallet. The wallet is exported in-session through the
cookie-authenticated `~secret@1.0/export` boundary and held in memory only, so
the recipient key is the identity itself and recovery follows the account. The
public message reveals the encryption format, purpose, verified owner,
ciphertext, wrapped key, IV, tag, and signature scope, but not playlist/profile
metadata or items. There is no private-playlist or
WeaveMail HTTP device. Owner-scoped reference discovery locates the ciphertext;
exact commitment and committer verification happen before local decryption,
and the decrypted payload schema provides the playlist domain check. Making a
playlist public writes the plaintext public snapshot and advances the same
reference. That transition is one-way because immutable public history cannot
be made secret later.

Private user preferences use the same separation. Each version is an immutable
cookie-signed `odysee-preferences@1.0` message containing only an AES-256-GCM
envelope. A generic `reference@1.0` init commitment is the stable preference
identity and same-owner set messages select newer snapshots. Readers discover
only locators whose indexed preference owner is the authenticated cookie
owner, hydrate and verify every exact reference/snapshot commitment, bind the
indexed owner to the verified committer, and fail closed on foreign ownership,
stale changes, or conflicting tied heads. The narrow
`odysee-preference@1.0` device is not a write device: it
authenticates the cookie wallet and seals or opens owner-bound
ciphertext without storing preference state. Its private/no-store response is
the only plaintext boundary; credentials and key material never enter public
messages.

Preference writes use exact readback as their acknowledgement. Query/listener
discovery is eventually consistent and is never required to expose the new
reference before a valid save can complete. The frontend retains the newest
exact-verified state per owner, so queued saves during index lag continue the
same reference chain rather than creating another init.

The [legacy playback worker](../decisions/legacy-playback.md) handles single
byte ranges at the manifest's own `lbry/<txid>:<nout>` URL. The page supplies
the data origin. The worker gets the whole stream record, recomputes the
transaction ID and parses the selected output. It verifies the descriptor
against the output's SHA-384 hash and each encrypted blob against its
descriptor entry. AES-CBC padding on the last blob determines the exact
plaintext length. The worker decrypts and slices requested blobs on demand.
Downloads use the same path and save only a complete response. Native
upload data IDs retain their existing delivery path.

For [fragmentable native MP4](../decisions/hls-video.md), the upload
record's data ID identifies a wallet-signed HLS VOD playlist. Its relative
streaming URL pins the playlist SHA-256 in a fragment. A disposable browser
key or the hosted wallet signs the pieces. The browser checks the playlist
and each whole item before playback or assembly into a downloadable fMP4.
Exact cache reads also work where a name host routes bare IDs to the page.
For other inputs the data ID identifies the original file.

Stock nodes may return the whole native item for a range request.

Generic `search@1.0` provides ranked locator discovery for homepage, category,
and text-search requests. The frontend maps filters and sort before the query,
preserves locator order, and exact-hydrates every result; Meilisearch remains
an index, never an object or authority source. Public native channel/Following
listings use that same ranked index. An operator worker applies the shared
verified upload revision projection before indexing one exact current locator
per root. Owner libraries/account summaries retain exact query enumeration.
See [native upload projection](../decisions/native-upload-projection.md) for
metadata snapshots, explicit clears, serialized writes, current versus exact
routes, and search-worker operation.
Watch-page related content is also a generic full-text search: a bounded
tag-and-title query plus a server-side current-claim exclusion replaces the
legacy recommendation endpoint, while exact hydration remains unchanged.

The [homepage computation](../decisions/homepage-compute.md) uses the
serving node's stock Lua device. Each build pins the program and editorial
plan. An unsigned request for a language and epoch hour yields a signed
hashpath. Only complete responses allow storage. The script selects exact
audio, video, image and Markdown streams with usable thumbnails and a
release time no later than the requested hour. Pinned claims take precedence
and media rows contain at most one stream from a signing channel. Local
content uses live discovery and can include scheduled releases.

The player sends one qualified playback to `odysee-file@1.0/view`.
The device stores a distinct marker per file, UTC day and viewer.
Its batch `view-count` key adds the [historical snapshot](views.md#cutover)
for legacy claims. Native IDs skip the historical read. These totals are
observational and do not affect verification. See the [store layout and
roll-up decision](../decisions/view-counter.md).

Other legacy-only interactive surfaces with no verifiable representation —
aggregate subscription counts and paid membership state — are excluded from
the trustless path and treated by the UI as progressive enhancements. The
video page renders fully from store reads alone.
