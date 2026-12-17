# Data sourcing

The legacy Odysee endpoints the seed stores consume, what each is trusted for,
and the exact verification obligations of the source device. The governing
principle (see [architecture.md](architecture.md#trust-model)): legacy
infrastructure is an **untrusted locator and transport**. It may point us at
data and carry bytes; it may not assert facts. Every served fact is re-derived
from raw bytes per the recipes in [lbry-data-model.md](lbry-data-model.md).

## Legacy endpoints

### SDK proxy — locator only

`POST https://api.na-backend.odysee.com/api/v1/proxy?m=<method>`, JSON-RPC 2.0.
Methods used:

- `resolve` (by `lbry://` URL) and `claim_search` (by claim IDs / channel ID)
  — return pre-digested claim JSON. Trusted **only** for hints: `txid`,
  `nout`, the `sd_hash` hint, and the signing channel's claim-id hint. Every
  one of these is subsequently proven or contradicted by raw bytes. The
  decoded `value` JSON is never served from this source.
- `transaction_show` (by txid) — returns `{hex: <raw_tx_hex>}`. The one SDK
  method whose payload **is** trustlessly verifiable: raw bytes, checked by
  txid recomputation. This is the backbone of the system.

Odysee web URLs convert to `lbry://` form before resolution (`:` → `#`).

### Blob CDN — fully verifiable

`GET http://blobcache-eu.odycdn.com:5569/blob?hash=<sha384hex>`; alternate
bases `blobcache-us.odycdn.com`, `blobcache.lbry.com`. Optional `edge_token`
query parameter; HTTP 403 signals a protected blob. The transport is
irrelevant to trust: blobs are self-addressing (`sha384(bytes)` must equal the
requested hash), so any mirror — or cache, or peer — is as good as the origin.

### Player CDN — not used on the trustless path

`player.odycdn.com` serves transcoded/progressive media
(`/api/v3/streams/free/<name>/<claim_id>/<sd6>.mp4`). The bytes it returns are
not, in general, the descriptor plaintext, and nothing binds them to any
commitment. It is an opaque, unverifiable fallback for legacy playback and is
excluded from the trustless serving path; verified playback reconstructs media
from hash-checked blobs.

### Commentron — legacy comments, per-item verifiable

`POST https://comments.odysee.tv/api/v2?m=<method>` (JSON-RPC:
`comment.List`, `comment.ByID`, `reaction.List`). Historical comments carry
their channel signature and signing timestamp, so each comment is
individually verifiable given the channel's committed public key:

```
digest = sha256( signing_ts_utf8 || reverse(channel_id_bytes) || comment_bytes )
```

64-byte compact secp256k1 signature (hex), verified as ECDSA/SHA-256 against
the channel key from raw channel evidence. Comments failing the check are
labeled or dropped by the reader. Legacy comment *writes* and moderation
methods are not part of this system; native writes replace them
([architecture.md](architecture.md#writes)).

### internal-apis — unverifiable aggregates

`https://api.odysee.com` (`/reaction/list`,
`/subscription/sub_count`, account flows). Server-side counters with no
verifiable representation. Progressive enhancement only: the UI may display
them; nothing depends on them, and no store commits them.

### Historical discovery

An offline Chainquery export supplies outpoints and metadata for the
[frozen image](search-index.md). Discovery suggests an outpoint to read.
Verify the transaction and output independently. Native writes enter
the live search tail through the cache hook. Use `query@1.0` for exact
structured reads.

## Sources in `odysee-store@1.0`

The legacy store answers `read` of a 43-character ID through
`hb_store_device`, untrusted, and nothing else. A missing unit is not found.
Each unit is built by the `lbry@1.0` codec from bytes the store checks first.
See [LBRY units](lbry-units.md).

### Transactions

- **Read by**: the base64url of the display-order txid.
- **Fetches**: `transaction_show` via the SDK proxy (`lbry-proxy-node`). An
  unknown txid is not found.
- **Checks**: the codec's ID for the bytes, `reverse(sha256d(raw))`, is the ID
  read.
- **Records**: the descriptor ID of each stream output's `sd-hash`, in the
  store's `index-store`.

### Stream descriptors

- **Read by**: a recorded descriptor ID (SHA-256 of the sd-hash bytes).
- **Fetches**: `GET <blob-node>/blob?hash=<96hex>` (default
  `http://blobcache-eu.odycdn.com:5569`), with the optional `edge-token`
  store option as the `edge_token` query parameter.
- **Checks**: `sha384(bytes)` equals the sd-hash, and the descriptor parses
  (hex fields, ordered blob list, zero-length terminator, blob sizes,
  `stream_hash`).
- **Records**: the ID of each blob it lists.

### Blobs

- **Read by**: a recorded blob ID (SHA-256 of the blob-hash bytes).
- **Fetches**: as descriptors.
- **Checks**: `sha384(bytes)` equals the blob hash before any message is
  built.

Claims are found through the claim table, built offline from the claim
export: `~lbry@1.0/claims/<claim-id>` holds `ao:<TxID>` for the transaction
of the claim's current output. The export can be stale; see the
[ClaimTrie gap](lbry-data-model.md#known-gaps).

Preloading the source and verifier on a stock node is covered in
[node-operators.md](node-operators.md).
