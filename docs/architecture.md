# Architecture

Seed nodes read legacy Odysee content through a trusted Forge device.
The LBRY codec can check immutable evidence independently of the data
source. Discovery, mutable names and display metadata depend on the
source. A client also depends on the serving node for the UI and for
which commitments survive the HTTP response.

For historical playback the manifest worker independently verifies the
selected output and media bytes, even when the data node differs from
the app host.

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

Legacy data is three kinds of unit, each one message with one commitment,
named by the commitment's `type`:

| `type` | the message | its ID |
|---|---|---|
| `transaction` | raw LBRY transaction bytes, and its claim outputs decoded under `outputs` | the txid, display order |
| `stream-descriptor` | raw stream-descriptor JSON | SHA-256 of sha384(bytes) = sd-hash |
| `blob` | raw encrypted blob bytes | SHA-256 of sha384(bytes) = blob-hash |

A claim is an output of the transaction that holds it. The messages, IDs
and the verification rule are specified in [LBRY units](lbry-units.md);
[lbry-data-model.md](lbry-data-model.md) gives the LBRY formats. `lbry@1.0`
is a codec, as `ans104@1.0` is: `from` gives the unit and its commitment from
its bytes, and `verify` re-derives both.

Commitments are **content-addressed**: the commitment's `signature` is the
native LBRY identifier itself (base64url of the txid or hash bytes), not
a signature by any wallet. No node vouches for the data; the data vouches for
itself, and `verify` re-runs the byte recipe from the committed raw bytes.

### 2. The legacy store

`odysee-store@1.0` is a store, behind `hb_store_device`, that the node lists
after its LMDB cache and claim table. It answers a read of an ID with the
unit that has it: the transaction with that txid, from the LBRY SDK, or a
descriptor or blob that a transaction or descriptor read through it named,
from the blob node. It has no other keys and no writes. See
[LBRY units](lbry-units.md#stores) and [the decision](../decisions/store-devices.md).

### 3. The UI

The Odysee web application is a fully static SPA, uploaded as an Arweave path
manifest and served by any HyperBEAM node via the `manifest@1.0` device:
`GET /<ManifestID>` serves the index page, `GET /<ManifestID>/assets/app.js`
serves assets, and the default `manifest-404: fallback` behaviour provides SPA
client-side routing. No web server, proxy, or SSR tier exists.

The UI talks to nodes over two channels:

- **Reads** use `GET /<ID>` for exact native IDs and for legacy
  transactions, descriptors and blobs, and the claim table for a claim's
  transaction ([reads](lbry-units.md#reads)). Each legacy unit verifies from
  its own bytes.
- **Writes** use the [selected signer](../decisions/wallet-signers.md) for
  Gateway Wallet commits or locally signed ANS-104 items.

The browser never uses the legacy SDK proxy as a product backend. In
HyperBEAM mode, every legacy-only SDK method fails at the SDK facade before
transport, and the fetch boundary blocks both configured proxy URLs as a
second guard. Sockety, Odysee livestream APIs, WHIP publishing, OME viewer
signaling, and the short-URL service are unavailable until native message
contracts exist.

## Node roles

**Seed nodes** list the legacy store among their stores and load
`lbry@1.0`. They need access to a legacy SDK proxy and blob sources.

**Replication-only nodes** may obtain existing messages by ID from seed
peers. They cannot serve arbitrary fresh legacy paths via the stock cache.
See [node operators](node-operators.md).

An attested serving node can also protect the delivery of the page and
execution of the verifier. The browser depends on the code it receives
and on the node for the codec's answer.

## Trust model

Legacy SDK/CDN endpoints are **untrusted locators and transports**. The SDK
proxy may lie about which claim a name resolves to or which outpoint is
current — that is a liveness/currentness concern, not an integrity one
(see the ClaimTrie gap in [lbry-data-model.md](lbry-data-model.md#known-gaps)).
It cannot forge content: every fact in an evidence message is re-derived from
committed raw bytes (raw transaction, raw claim protobuf, raw blob), and the
channel public key is always extracted from the raw channel claim — never
taken from SDK JSON.

LBRY commitments carry no committer. Stock v0.11.1 removes
unsigned commitments on device invocation. A cache-device response can
therefore contain only transport commitments. A further `/verify` step
can see an empty set and return true. Require a specific commitment with
`ids` where the commitment is present. `GET /<ID>` keeps the commitment that
the ID names; elsewhere decode the unit's bytes with the codec.

The codec checks the whole unit: its keys and values, and the commitment's
fields, must be what its bytes give. A transaction does not establish channel
attestation or current ownership of a name: a signed claim's signature is
checked against the channel's own transaction.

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

Use the claim table, `/~cache@1.0/read?read=~lbry@1.0/claims/<40hex>`, to
find the transaction of the claim's current output.

## Writes

A native channel is a stock `reference@1.0` whose value is its signed profile
item. A profile edit writes a new item and sets the reference; every ID of
the channel shows its head. This does not change authentication or
Google-account linking.

The [wallet signer](../decisions/wallet-signers.md) owns write transport.

1. Gateway signup calls `GET /~secret@1.0/generate?persist=client`. The browser
   returns both Secure, HttpOnly cookies on same-origin requests. The key is
   available to the node during signing and stays in the browser across node
   restarts. The request pipeline uses only kernel hooks.
   The client posts a `payload` subject to `~message@1.0/commit` with
   `commitment-device=secret@1.0`. The configured ANS-104 signer returns
   signed metadata without storing it. Gateway video is committed locally.
2. Browser wallets sign ANS-104 data items. Check the active address, owner,
   signature, target, payload and tags before sending the original bytes.
   For [both signers](../decisions/stock-writes.md#where-a-write-goes),
   the page sends signed metadata, including HLS playlists, without cookies
   to the node's `/~relay@1.0/call`. The relay posts the item itself to the
   configured bundler's `/~bundler@1.0/tx`. Once the returned `id` header
   matches the locally computed item ID, the page posts the same bytes to
   the node's `/~ans104@1.0/deserialize&cache-control=no-cache,store` and
   checks the ANS-104 commitment under that ID. Only the local store retries.
   Video and disposable-key thumbnails stay on the serving node.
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

Use `/~cache@1.0/read?read=<ID>` for native reads on both host forms.
A bare ID can select the site manifest on a name host. To verify a reference
init or set, select its exact commitment and send the record as the explicit
subject of `POST /~message@1.0/verify`. Calling `/verify` on the reference
itself follows the reference to its current value.

Reactions and subscriptions model changes as contiguous append-only
revisions. Uploads, channels and comments are stock `reference@1.0`s whose
value is their current signed item. Playlists separate identity from content: each save writes an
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
key signs the pieces. The browser checks the playlist
and each whole item before playback or assembly into a downloadable fMP4.
Exact cache reads also work where a name host routes bare IDs to the page.
For other inputs the data ID identifies the original file.

Stock nodes may return the whole native item for a range request.

Use `search-index@1.0/query` for ranked discovery, public channel content
and Following. The caller sends filters, sort and a cursor. Preserve
locator order through exact hydration. The index holds each committed
upload message, root, edit or delete, as its own result. Owner libraries and account
summaries use exact query enumeration. See [native upload
projection](../decisions/native-upload-projection.md) for metadata,
explicit clears, serialized writes and the distinction between current
and exact reads.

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

The [candidate launcher](../scripts/candidate.sh) uses
[`search-index@1.0`](search-index.md) over an offline image and a
writable tail. Its cache hook indexes every committed message with one
projection and no node policy: words from human-readable values, exact
terms from short scalars and the committer as `signer`. The page's
filters name the keys of its uploads and of decoded LBRY claims, and the
writer [signs two derived fields](search-index.md#what-the-page-writes).
The legacy image holds each claim's transaction message under the
transaction ID. Hook reads stay local even with the stock source and
match stores enabled. The [caller inventory](search-requests.md)
documents the requests. See the [page contract](search-index.md#page-request-contract)
and the [earlier policy's coverage](search-parity.md).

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
