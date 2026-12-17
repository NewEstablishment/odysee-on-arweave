# LBRY units

Legacy LBRY data is three kinds of HyperBEAM message: transactions, stream
descriptors and blobs. Each is read by its ID with `GET /<ID>`, carries one
`lbry@1.0` commitment whose key is that ID, and verifies with stock
`hb_message:verify(Msg, #{ <<"ids">> => <<"all">> }, Opts)` on any node that
can load `lbry@1.0`. Claims are not units of their own: a claim is an output
of the transaction that holds it.

## IDs

| Unit | ID |
|---|---|
| Transaction | base64url of the 32 txid bytes in display order (`hb_util:human_id(binary:decode_hex(TxIDHex))`) |
| Stream descriptor | base64url of `sha256(sha384(raw))`, i.e. SHA-256 of the 48 `sd-hash` bytes |
| Blob | base64url of `sha256(sha384(data))`, i.e. SHA-256 of the 48 `blob-hash` bytes |

A stream descriptor is also an LBRY blob, so its bytes have one ID whichever
way they are read. The store serves an ID as a descriptor when a transaction
named it as a stream's `sd-hash`, and as a blob when a descriptor listed it.

## Transaction

```
raw       binary   the serialized LBRY transaction
outputs   map      present when the transaction has claim outputs
  "<nout>"  map    one per claim output; key is the decimal output index
    claim-id            binary  40 lowercase hex, display order
    claim-op            binary  "create" or "update"
    claim-name          binary  the name in the claim script
    claim               binary  the claim bytes in the script (the envelope)
    value               map     Odysee-shaped value decoded from the claim
                                protobuf; streams only (see below)
    sd-hash             binary  96 lowercase hex; streams only
    signing-channel-id  binary  40 lowercase hex, display order; signed claims
    claim-signature     binary  64 bytes, r || s; signed claims
    public-key          binary  66 lowercase hex, compressed secp256k1;
                                channels only
```

Outputs that are not claims (payments, supports) are not listed: they are in
`raw`. A key is absent when the claim does not have it; no key is ever empty
or null.

`claim-op` is what the script says. A create's `claim-id` is derived from the
transaction (`hash160(txid_internal || nout:32/big)`, reversed); an update's is
the claim hash its script names.

`value` has the keys the SDK's JSON gives for a stream claim, where present:
`title`, `description`, `thumbnail` (`url`), `tags` (list), `languages`
(list), `license`, `license_url`, `author`, `release_time` (integer),
`stream_type`, `source` (`hash`, `name`, `size` (integer), `media_type`,
`url`, `sd_hash`), `video` (`width`, `height`, `duration`, integers), `audio`
(`duration`). Channel, repost and collection claims carry no `value`; their
fields are in `claim`.

Signed claims: `signing-channel-id` and `claim-signature` are what the
envelope says, not a check. To check a v2 signature, read the channel's claim
(its transaction, by the claim table), take the output whose `claim-id` is
`signing-channel-id`, and verify `claim-signature` with its `public-key` over
`sha256(first_input || channel_hash || claim_message)`, where `first_input` is
the first input's previous txid (internal order) and output index
(`:32/little`) from `raw`, `channel_hash` the 20 signing-channel bytes in
internal order, and `claim_message` the envelope after its first 85 bytes.
Version 1 claims sign a different digest; see `docs/lbry-data-model.md`.

## Stream descriptor

```
raw                  binary  the descriptor JSON bytes
sd-hash              binary  96 lowercase hex, sha384(raw)
stream-type          binary  as in the JSON
stream-name          binary  hex, as in the JSON
suggested-file-name  binary  hex, as in the JSON
key                  binary  32 lowercase hex (AES-128 key)
stream-hash          binary  96 lowercase hex
blobs                list    in order, the terminator last
  blob-num   integer
  length     integer  bytes of the encrypted blob; 0 for the terminator
  iv         binary   32 lowercase hex
  blob-hash  binary   96 lowercase hex; absent on the terminator
```

A blob's ID is the SHA-256 of its `blob-hash` bytes, base64url.

## Blob

```
data       binary  the encrypted blob bytes
blob-hash  binary  96 lowercase hex, sha384(data)
```

## Commitment

```
commitments
  <ID>
    commitment-device  "lbry@1.0"
    type               "transaction" | "stream-descriptor" | "blob"
    signature          base64url of the native ID bytes: the 32 display-order
                       txid bytes, or the 48 SHA-384 bytes
    committed          every key of the unit, sorted
```

There is no `committer` and no `keyid`: the commitment is unsigned. The
commitment's key is the unit's ID, which HTTP signatures derive from
`signature` (itself when 32 bytes, its SHA-256 otherwise), so it survives the
wire.

`lbry@1.0` verifies a commitment by re-deriving the whole unit from its LBRY
bytes (`raw`, or `data` for a blob) with the `type` named, and comparing:
the unit's keys and values, `committed` and `signature` must all be what the
bytes give. Any difference, a missing key or an extra committed key, is
`false`.

## The codec

`lbry@1.0` is a codec, as `ans104@1.0` is:

- `from`: LBRY bytes to the message with its commitment. The request names
  the kind: `type` is `transaction`, `stream-descriptor` or `blob`.
  `hb_message:convert(Raw, <<"structured@1.0">>, #{ <<"device">> =>
  <<"lbry@1.0">>, <<"type">> => <<"transaction">> }, Opts)`.
- `to`: the message to its LBRY bytes.
- `commit`: give a message the commitment its bytes derive.
- `verify`: as above.

## Reads

| Read | Gives |
|---|---|
| `GET /<TxID>` | the transaction |
| `GET /~cache@1.0/read?read=~lbry@1.0/claims/<claim-id>` | the transaction holding the claim's current output (claim table) |
| `GET /<descriptor ID>` | the stream descriptor |
| `GET /<blob ID>` | the blob |

The claim table maps `~lbry@1.0/claims/<claim-id>` to `ao:<TxID>`. Find the
claim in the transaction's `outputs` by `claim-id`.

A node's `odysee-store@1.0` store finds a transaction by its ID through the
LBRY SDK. It records each stream's descriptor ID when it serves the
transaction, and each blob ID when it serves the descriptor, so a descriptor
or blob is found once the unit naming it has been read through that node.
