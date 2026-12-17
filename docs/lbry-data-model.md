# The verifiable LBRY data model

Byte-precise specification of every LBRY structure the system verifies. This
is the reference for the `lbry@1.0` codec and for browser-side
re-verification; the messages and their commitment are in
[LBRY units](lbry-units.md).
System context: [architecture.md](architecture.md); where the bytes come from:
[data-sourcing.md](data-sourcing.md).

Conventions: `sha256d(X)` = `sha256(sha256(X))`. "Internal order" is the
natural output byte order of a hash; "display order" is its byte-reversed
form, shown as lowercase hex (Bitcoin convention). `hash160(X)` =
`ripemd160(sha256(X))`. All integer field widths are given explicitly.

## Transactions

LBRY transactions are Bitcoin-style: version, input list (each
`prev_tx_hash:32` internal order, `prev_nout:32/little`, scriptSig, sequence),
output list (each `amount:64/little`, scriptPubKey), locktime; var-int list
lengths and script lengths.

```
txid_internal = sha256d(raw_tx)                 %% 32 bytes, internal order
txid_display  = hex(reverse(txid_internal))     %% 64 lowercase hex chars
```

A transaction fetched by txid is accepted only if the locally recomputed
display txid equals the requested key.

## Claim scripts

LBRY extends output scripts with claim prefixes ahead of a standard P2PKH
payment tail (`76 a9 14 <hash160(pubkey)> 88 ac`):

- **Create** (`OP_CLAIM_NAME` = `0xb5`):
  `b5 <push name> <push claim_bytes> OP_2DROP(6d) OP_DROP(75) <payment-script>`
- **Update** (`OP_UPDATE_CLAIM` = `0xb7`):
  `b7 <push name> <push claim_hash:20> <push claim_bytes> OP_2DROP OP_2DROP <payment-script>`
  where `claim_hash` is the 20-byte claim hash in internal (reversed) order.

### claim_id

A claim ID is 20 bytes, displayed as 40 lowercase hex chars.

- **Create outputs — hash-derived:**

  ```
  claim_hash       = hash160( txid_internal(32) || nout:32/big )
  claim_id_display = hex(reverse(claim_hash))
  ```

  where `txid_internal` is `sha256d(raw_tx)` of the *containing* transaction
  and `nout` is the output index. Anyone holding the raw transaction derives
  the claim ID; the SDK cannot forge it.

- **Update outputs — asserted:** the 20-byte claim hash is a script literal.
  The output only *claims* to update that ID; on its own it proves nothing.

### Update ancestry: upgrading asserted to ancestor-derived

An update's claim ID becomes proven by walking the spend chain back to the
`OP_CLAIM_NAME` create that hash-derives it. Per hop, verify the spending
input's P2PKH signature:

- scriptSig must be exactly `<push (DER_sig || 0x01)> <push pubkey>`
  (SIGHASH_ALL only), and `hash160(pubkey)` must equal the parent payment
  script's recipient hash.
- Signature digest is the legacy Bitcoin SIGHASH_ALL digest with
  **scriptCode = the parent output's FULL scriptPubKey, claim prefix
  included** (LBRY hashes the entire executing script, unlike scriptCode
  narrowing in some Bitcoin descendants).
- Candidate uniqueness: every input's parent transaction must be present in
  the proof material, and exactly one input of each child may spend an output
  carrying the claim ID. Cycles rejected; walk depth limited (default 128).

`lbry@1.0` does not walk ancestry: an update's `claim-id` is the claim hash
its script names, an assertion. The claim table, built from the claim export,
names a claim's current output.

## Claim value envelopes

The pushed `claim_bytes` decode by first byte:

- `<<0, Protobuf/binary>>` — v2 protobuf, unsigned.
- `<<1, SigningChannelHash:20/binary, Signature:64/binary, Protobuf/binary>>`
  — v2 protobuf, **signed**. `SigningChannelHash` is the signing channel's
  claim hash in internal (reversed) order; `Signature` is a compact secp256k1
  signature, `r || s`, 32+32 bytes.
- `<<8, 1, 16, Type, ...>>` — v1 protobuf. Type 1 carries a stream and
  type 2 carries a certificate.
- `<<"{", ...>>` — v0 JSON. See [Known gaps](#known-gaps).

## Channel signatures

V1 signs `sha256(address || unsigned_claim || certificate_id)`. For a
mainnet P2PKH claim output, the decoded address is byte 85 followed by the
20-byte public key hash and the first four bytes of their double SHA-256.
The unsigned claim is the original protobuf up to the final field 5.
The 20-byte certificate ID is in display order. Publisher field 2 values
1 and 3 both occur on SHA-256 signatures verified by type 3 (secp256k1)
certificates. For example, `9c38db124b85736adbcca48cdf34877d2110bbcd`
has publisher value 1. The certificate declares the key type independently.
Publisher and certificate type 2 remain unsupported. A claim output's
`signing-channel-id` and `claim-signature` are what the envelope says; the
reader checks them against the channel's own transaction.

The digest a channel signs over a v2 claim:

```
digest = sha256(
    first_input.prev_tx_hash(32, internal order)
 || first_input.prev_nout:32/little
 || signing_channel_hash(20)
 || claim_protobuf_bytes
)
```

where `first_input` is the first input of the transaction *containing the
signed claim*, and `claim_protobuf_bytes` is the protobuf body from the
envelope (after the 85-byte signed-envelope header).

Verification, ECDSA over secp256k1 with SHA-256:

- Signature is the envelope's 64-byte compact `<<R:256, S:256>>`; require
  `0 < R, S < N`. High-S values are accepted (both `S` and `N − S` verify on
  chain; do not enforce low-S). Convert to DER for the underlying crypto call.
- The channel public key is taken **from the raw channel claim's protobuf**
  (`Channel.public_key`, path below) — never from SDK JSON. On-chain
  encodings: 33-byte compressed (`02`/`03`), 65-byte uncompressed (`04`), or
  DER/SPKI-wrapped secp256k1. Normalize to 33-byte compressed; reject foreign
  curve OIDs, off-curve points, and non-canonical field elements
  (`X` or `Y >= p`).
- **Binding check**: the envelope's `signing_channel_hash` must equal
  `reverse(channel_claim_id_bytes)` of the channel evidence used for the key.
  Without this, a valid signature from the *wrong* channel would pass.

Unsigned claims fail closed on any path that promises channel attribution.

## Protobuf field paths

The v1 descriptor path is `Claim.stream` (3), `Stream.source` (3),
`Source.source` (3). The hash must be 48 bytes. Stream field 2 contains
metadata. Certificate field 4 of the claim carries the public key in its
own field 4. The publisher signature contains the compact signature in
field 3 and the certificate ID in field 4.

V2 uses the following paths.

- `Claim.stream` = field 1; `Claim.channel` = field 2 (oneof).
- `Stream.source` = field 1 (within stream); `Source.sd_hash` = field 6,
  exactly 48 bytes (SHA-384).
- `Channel.public_key` = field 1 (within channel).

## The stream layer

A stream claim's `sd_hash` is the SHA-384 of the **stream descriptor blob**, a
JSON document. Descriptor fields (string fields hex-encoded):

- `stream_type` — `"lbryfile"`.
- `stream_name`, `suggested_file_name` — hex-encoded names.
- `key` — hex of the 16-byte AES-128 content key.
- `stream_hash` — 48-byte stream hash (structural; recomputed as
  `sha384(stream_name_hex || key_hex || suggested_file_name_hex || sha384(concatenated blob hashsums))`).
- `blobs` — ordered list of `{blob_num, length, iv, blob_hash}` where `iv` is
  hex of 16 bytes, `length` is the **encrypted** byte length, and
  `blob_hash` is hex of `sha384(encrypted_blob_bytes)` — followed by a final
  zero-length terminator entry carrying no `blob_hash`.

Size rules: every non-final data blob is exactly **2,097,152** encrypted
bytes; the final data blob is ≤ 2,097,152 and 16-byte aligned. The plaintext
stride is **2,097,151** bytes per blob (one PKCS7 pad byte minimum consumes
the difference).

Decryption: per blob, AES-128-CBC with the descriptor `key` and the blob's
`iv`, then PKCS7 unpad; concatenate plaintexts in `blob_num` order.

The browser worker maps plaintext offset `O` to blob `N = O div 2097151`
at intra-blob offset `O rem 2097151`. It fetches and verifies whole blobs
before decrypting the requested window. Exact stream size =
`2097151 × (num_data_blobs − 1) + plaintext_size(last_blob)` — computable by
fetching only the final blob.

Verification order for a stream: descriptor bytes hash to `sd_hash`; the
descriptor parses structurally (terminator present, size rules hold); each
fetched data blob hashes to its `blob_hash` **before** decryption is
attempted.

## The commitment representation

Each unit (transaction, stream descriptor, blob) is one message with one
`lbry@1.0` commitment: no wallet, no committer. Its key is the unit's ID, the
base64url of the native ID bytes (the 32 display-order txid bytes), or of
their SHA-256 when they are not 32 bytes (the 48-byte sd-hash and blob-hash).
`verify` re-derives the whole unit from its bytes. See
[LBRY units](lbry-units.md#commitment).

## Known gaps

- **No ClaimTrie currentness proof.** Name → claim resolution (the search
  image) and claim-id → *current* transaction (the claim table) come from an
  offline export, which can be stale or name a losing claim. Everything in a
  transaction is verified; which output is "the" current one is not.
- **No block inclusion / SPV by default.** A verified transaction is
  internally consistent but not proven to be on the LBRY chain. An optional
  stronger tier exists: MMR commitments over block headers (peak bagging by
  right-to-left sha256d, membership and consistency proofs, 1024-header chunk
  subtree roots, Electrum-style transaction-merkle folds) against a trust
  root pinned in node options. Not required by the default trust model.
- **V0 JSON remains undecoded.** Live version 0.0.3 streams include
  `9456f084664a924117a388c3d363380d001363a5`. Support requires projecting
  JSON metadata and independently validating `sources.lbry_sd_hash` in
  the commitment codec and the browser playback worker.
- **V1 attribution is limited to mainnet P2PKH outputs and secp256k1.**
  Unsigned videos have no channel attribution.
