# Architecture

Seed nodes read legacy Odysee content through a trusted Forge device.
The LBRY codec can check immutable evidence independently of the data
source. Discovery, mutable names and display metadata depend on the
source. A client also depends on the serving node for the UI and for
which commitments survive the HTTP response.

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
  behaviour (`read`, `write`, `list`, `match`, …). Reads try each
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

### 2. Read-only source stores

After local caches, five remote entries use the generic `hb_store_device`
adapter and one Forge device, `odysee-store@1.0`. Each call uses
`hb_ao:raw` with the store as the base and the store request as the request.
The base's `source` selects a reader in the archive.

1. `odysee` owns the `odysee/...` namespace, classifies bare keys, looks
   up names and claim IDs, and delegates to the native readers. It also
   handles `list` for channel claims and outpoints.
2. `claim-output` reads `<txid>:<nout>`, optionally walking update ancestry.
3. `transaction` reads a 64-hex txid.
4. `descriptor` parses descriptors by SHA-384.
5. `blob` reads encrypted bytes by SHA-384.

All five accept `read`. None implements `match` or writes. Separate bases
preserve the kernel's normal fallthrough and per-source options. The adapter
removes bases for the same device from the nested store stack. The source
and verifier archives each include private copies of the shared `lib_lbry_*`
libraries. See [the decision](../decisions/store-devices.md) and
[verification by source](data-sourcing.md).

### 3. The UI

The Odysee web application is a fully static SPA, uploaded as an Arweave path
manifest and served by any HyperBEAM node via the `manifest@1.0` device:
`GET /<ManifestID>` serves the index page, `GET /<ManifestID>/assets/app.js`
serves assets, and the default `manifest-404: fallback` behaviour provides SPA
client-side routing. No web server, proxy, or SSR tier exists.

The UI talks to nodes over two channels:

- **Reads** use `GET` against message IDs or `/~cache@1.0/read` for
  store paths. The browser can request bundled JSON. Transport signatures
  alone provide no evidence of a valid LBRY channel signature.
- **Writes** are `POST` requests carrying `?!=true` (or an inline `&!` path
  flag), which the stock `~auth-hook@1.0` request hook intercepts and signs
  with a node-hosted per-user wallet. See "Writes" below.

The browser never uses the legacy SDK proxy as a product backend. In
HyperBEAM mode, every legacy-only SDK method fails at the SDK facade before
transport, and the fetch boundary blocks both configured proxy URLs as a
second guard. Sockety, Odysee livestream APIs, WHIP publishing, OME viewer
signaling, and the short-URL service are unavailable until native message
contracts exist.

## Node roles

**Seed nodes** need the generic adapter (an upstream proposal on v0.11.1)
and the `odysee-store@1.0` and `lbry@1.0` archives. Only seeds need access
to the legacy SDK proxy and blob CDNs. Neither archive needs application
modules installed on the Erlang code path.

**Serving nodes** run stock HyperBEAM with two configuration entries: a
`trusted-devices` pin for `lbry@1.0` (or a `trusted-device-signers` entry
naming the publisher's address), and one or more `hb_store_remote_node`
entries pointed at seed peers. They replicate evidence messages from seeds via
`/~cache@1.0/read`, verify them through `lbry@1.0`, cache locally, and serve
clients. A serving node never contacts legacy infrastructure and needs no code
from this repository — the device loads from its published Forge archive.
Config recipes for both roles: [node-operators.md](node-operators.md).

**TEE routing nodes.** This is how end-user trust is actually established.
Serving nodes run inside attested trusted-execution environments and terminate
the client's TLS connection *inside* the enclave; routing nodes direct client
traffic across the attested mesh. Because the connection is bytes-correct from
inside a measured enclave, the client trusts what it receives without running
any verification of its own — which it could not meaningfully do anyway
against code the node itself served. The peer-to-peer commitment layer keeps
the enclaves honest with respect to each other (a TEE still verifies evidence
it replicates), so operators can form CDN-like topologies (range-request
fan-out, regional replication) without expanding the trust surface.

## Trust model

The operator selects executable archives via the preload index or device
trust configuration. Separately, `trusted: true` lets the adapter return
the device's answer to any path or list request without comparing its
AO ID with the request. A reader trusts the node and its selected device.

The SDK can supply stale locators. The verifier can check raw bytes against
a known txid or SHA-384 and check signed stream envelopes against embedded
channel evidence. Establishing chain inclusion and name currentness would
also require a canonical header chain, inclusion proofs and ClaimTrie
proofs. See [known gaps](lbry-data-model.md#known-gaps).

The facade requests verification of available commitments via
`hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, Opts)`. A reader
requiring LBRY proof must also check that the expected native commitments
are present. The [HTTP comparison](store-device-validation.md) found
responses carrying only transport commitments.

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

Content policy is an upstream HyperBEAM concern, not an Odysee application
device and not a browser authority. The generic `blacklist@1.0` device runs in
both the HTTP request and response hooks. Request evaluation catches an
identifier in a route before resolution; response evaluation catches typed
identifiers revealed by a store read, including LBRY claim and signing-channel
IDs committed by `lbry@1.0` evidence.

Geographic rules derive the client IP from the private direct-socket field.
Only an explicitly trusted proxy may replace it with `X-Real-IP`. The node
looks the address up in a local MMDB database and retains country data only for
the duration of the request. Policy snapshots contain content subjects and
geographic conditions, never viewer data. Signed immutable policy snapshots,
local databases, and node-selected configuration avoid a mandatory central
policy or geolocation service.

Operators may split policy into a main global provider set and ISO-code-keyed
country providers. The device refreshes every configured source into one
atomic local generation. For a candidate subject, it checks the global rules,
resolves the country only if needed, and then evaluates matching country-bound
and structured geographic rules. Provider retrieval is never in the request
path.

The response hook is also the media enforcement point. Stream media responses
carry the committed claim and signing-channel identities; direct hash-only
media routes are disabled when policy providers are active because they lack
that relationship. The static frontend only turns `451` and affected
`503 location-unavailable` responses into unavailable placeholders.

### The bare-claim-id caveat (`?IS_ID`)

`GET /<ID>` short-circuits to a store read only when the first path segment
satisfies HyperBEAM's `?IS_ID` macro, which accepts binaries of byte size
42, 43 (base64url IDs), or 32 (native hashes). A bare 40-hex LBRY claim ID is
none of these, so `GET /9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49` does not
trigger single-ID resolution on a stock node.

Two mitigations, in order of preference today:

- **Namespaced store paths work now**: the stock `~cache@1.0` device reads
  arbitrary store paths, so `GET /~cache@1.0/read?read=odysee/claim-id/<40hex>`
  reaches the facade store on any node that stacks it. All UI read paths use
  this form.
- **Anticipated upstream extension**: `?IS_ID` extended to accept 40-byte hex
  identifiers, enabling bare `GET /<claim-id>`. This is an upstream HyperBEAM
  change with its own justification, not part of this repository.

## Writes

Native profile metadata uses contiguous owner-signed full revisions rooted in
the existing profile ID; friendly channel routes project current metadata and
exact historical reads do not advance. See
[profile revisions](../decisions/native-profile-revisions.md). This does not
change authentication or Google-account linking.

There is no custom write device. Uploads, comments, reactions, playlists,
subscriptions, encrypted preference snapshots, and moderation events are
ordinary committed messages, using stock HyperBEAM machinery end to end:

1. The client sends `POST //id?committers=all&%21`. On HyperBEAM v0.11.1 the
   leading `//` makes the request message the base, and unscoped keys apply to
   every stage, so the node sets `auth-hook-commit-key` to a key no request
   uses: the hook then signs the request once and re-signs no stage, which
   keeps one locator per semantic write. The stock `~auth-hook@1.0`
   request hook (in the default `on/request` pipeline) matches the `!` commit
   flag, derives a per-user secret via its secret provider (HTTP Basic by
   default; a cookie provider for anonymous-but-stable identity), obtains the
   user's node-hosted wallet from `~secret@1.0`, and signs the `!`-marked
   application message with a real RSA-PSS commitment. Transport, credential,
   browser fetch, and commit-control fields are removed before that commitment.
   The user never handles key material.
2. The node persists verified signed inbound messages to a dedicated
   `cache-http` filesystem store (`store-all-signed`, default on); every
   cache write also populates the `~match@1.0` reverse index in its target
   store, so query-serving nodes include `cache-http` in their `store` and
   `match-index` stacks.
3. Readers discover writes via `~query@1.0`'s exact-match index —
   `POST /~query@1.0/only` with equality selectors (schema, type, target,
   author) returns matching message paths — and hydrate them with exact
   immutable reads. Query selectors contain only committed application fields.
   If older writes produced multiple locators for one semantic message,
   deduplication preserves discovery order but prefers a locator whose exact
   named commitment verifies.
4. Native account ownership is the verified committer established by the
   cookie-derived node wallet. Claimed profile/channel fields are display
   metadata only. Product projections such as comment revisions, reactions,
   and subscriptions accept only contiguous same-committer chains. Public
   playlist content is an independently addressable immutable full snapshot;
   the pinned generic `reference@1.0` init commitment supplies its stable route
   and same-owner set messages select later snapshots.
   Historical LBRY ownership remains governed by its separately verified
   source evidence.

   The browser keeps only an active/saved profile hint. At authentication it
   asks the node for the cookie owner, exact-hydrates candidate channel
   profiles, and creates a native Redux user only for a same-committer match.
   Preference hydration follows that verification during startup.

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

The configured cookie deployment persists hosted wallets in the node's private
store and warms recovered wallets in memory. A valid cookie therefore maps to
the same committer after a process restart. Credential verification excludes
the application `body`; only after the cookie is verified is the complete
message signed. Native comment text can consequently live in `body`, making an
exact immutable read the comment document while older `comment`/`text` fields
remain read-compatible.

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
owner's own hosted wallet. The wallet is exported in-session through the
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
authenticates the cookie-owned hosted wallet and seals or opens owner-bound
ciphertext without storing preference state. Its private/no-store response is
the only plaintext boundary; credentials and key material never enter public
messages.

Preference writes use exact readback as their acknowledgement. Query/listener
discovery is eventually consistent and is never required to expose the new
reference before a valid save can complete. The frontend retains the newest
exact-verified state per owner, so queued saves during index lag continue the
same reference chain rather than creating another init.

HTTP delivery supports one RFC 7233 byte range. Range-aware cache/source stores
receive the requested bounds directly; locally materialized immutable bodies
are sliced at the HTTP boundary and returned as an unsigned derived `206`
representation, leaving the exact whole message as the verification surface.
For historical LBRY media, an open-ended browser range remains bounded to one
plaintext source blob by default and ends on the verified descriptor's blob
boundary when possible. The next request therefore starts at the next source
blob instead of refetching an overlap. Explicit closed ranges and the final
end-of-file window remain exact, and every fetched encrypted blob is still
hash-verified before decryption. The frontend does not synthesize scrub-preview
sprites from HyperBEAM media, because doing so would create a hidden second
player that competes with playback by seeking across the external source.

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

Static manifests embed homepage presentation templates, not node-specific
claim selections. The node stores its immutable Lua materializer and homepage
plan, runs the computation against its own configured stores, and publishes
node-signed `odysee-homepage@1.0` snapshots. Stock `cron@1.0` refreshes all
languages every hour. The browser uses `query@1.0` only for locator discovery,
then exact-hydrates and verifies the node committer before using a snapshot.
There is no SSR timer or filesystem snapshot authority. Homepage selection
accepts only exact-hydrated audio, video, image, and Markdown blog-post streams
with a usable thumbnail, and rejects media whose effective release time is in
the future; the separate manifest-local content selection applies the same
media and thumbnail eligibility before emitting immutable IDs while retaining
scheduled content.

Observational analytics are recorded by the reusable `analytics@1.0` device.
Odysee maps playback to generic subject engagement in the frontend, while the
device exposes only aggregate counts and wallet-authenticated reports. The
Odysee file adapter lazily imports a missing historical view baseline with the
node signer when a legacy claim is first hydrated for view display. Operators
can also perform a one-time owner-authenticated bulk import before retiring the
legacy source. Native qualified engagement is added after cutover. These analytics remain
non-authoritative signals and do not affect content verification.

Other legacy-only interactive surfaces with no verifiable representation —
aggregate subscription counts and paid membership state — are excluded from
the trustless path and treated by the UI as progressive enhancements. The
video page renders fully from store reads alone.
