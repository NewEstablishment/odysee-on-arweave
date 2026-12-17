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
    claim-type          binary  "stream", "channel", "collection" or
                                "repost", as the claim bytes say
    claim               binary  the claim bytes in the script (the envelope)
    value               map     the claim's value as the SDK's JSON gives it,
                                decoded from the claim protobuf (see below)
    sd-hash             binary  96 lowercase hex; streams only
    signing-channel-id  binary  40 lowercase hex, display order; signed claims
    claim-signature     binary  64 bytes, r || s; signed claims
    public-key          binary  66 lowercase hex, compressed secp256k1;
                                channels only
```

Outputs that are not claims (payments, supports) are not listed: they are in
`raw`. A key is absent when the claim does not have it.

`claim-op` is what the script says. A create's `claim-id` is derived from the
transaction (`hash160(txid_internal || nout:32/big)`, reversed); an update's is
the claim hash its script names.

`claim-type` is `stream` for JSON (version 0) claims, `stream` or `channel`
for version 1 claims, and the claim's `oneof type` for version 2 claims.

`value` has the keys the SDK's JSON gives for the claim, where present, with
the SDK's names and shapes. Every version 2 claim may have `title`,
`description`, `thumbnail` (`url`), `tags` (list), `languages` (list of the
SDK's tags: language, script and region names joined by `-`, such as `en`,
`zh-Hans` or `pt-BR`; a numbered region is written without its `R`, as
`es-419`) and `locations` (list of `country`, `state`, `city`, `code`). Then,
by type:

- stream: `author`, `license`, `license_url`, `release_time` (integer),
  `stream_type`, `source` (`hash`, `name`, `size` (integer), `media_type`,
  `url`, `sd_hash`), `image` (`width`, `height`), `video` (`width`, `height`,
  `duration`), `audio` (`duration`), integers;
- channel: `email`, `website_url`, `cover` (`url`);
- collection: `claims` (list of claim IDs, display order);
- repost: `claim_id`, the reposted claim's ID.

A version 1 stream has `title`, `description`, `author`, `license`,
`license_url`, `thumbnail`, `languages` (one), `tags` (`mature` when its
`nsfw` flag is set), `stream_type` and `source` (`sd_hash`, `media_type`).
A JSON (version 0) claim is a stream, read as the SDK reads it: `title`,
`description`, `author`, `license`, `license_url`, `thumbnail`, `languages`
(`English` is `en`), `tags` (`mature` when `nsfw`), `stream_type` and `source`
(`sd_hash` from `sources/lbry_sd_hash`, `media_type` from `content_type` or
`content-type`); its `sd-hash` is that `sd_hash`. Version 1 channels carry no
`value`. Not decoded: a stream's
`fee`, a channel's `featured` list and its key in the value (it is
`public-key`), location coordinates, a collection's `list_type`.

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
raw      binary  the descriptor JSON bytes, which must be a valid descriptor
sd-hash  binary  96 lowercase hex, sha384(raw)
```

The descriptor's fields are in `raw`, as LBRY gives them: `key`, `blobs`
(each with `blob_num`, `length`, `iv` and, but for the terminator,
`blob_hash`), `stream_name`, `suggested_file_name`, `stream_hash`,
`stream_type`. A blob's ID is the SHA-256 of its `blob_hash` bytes, base64url.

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
the unit's keys and values, and the commitment's four fields, must be what
the bytes give. Any difference is `false`: a changed or missing key, another
committed key, or another commitment field (a `committer`, say).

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
| `GET /<TxID>` | the transaction, with its `lbry@1.0` commitment |
| `GET /~cache@1.0/read?read=~lbry@1.0/claims/<claim-id>` | the keys of the transaction holding the claim's current output (claim table), committed by the node, not by `lbry@1.0` |
| `GET /<descriptor ID>` | the stream descriptor, with its commitment |
| `GET /<blob ID>` | the blob, with its commitment |

A transaction's `outputs` is a nested message: ask with `accept-bundle: true`
(the HyperBEAM client sends it), or the reply links `outputs` by an ID that
no store holds.

The claim table maps `~lbry@1.0/claims/<claim-id>` to `ao:<TxID>`
(`scripts/build-claim-table.escript` builds it from the claim export). A stock
node answers the claim path with the transaction's `raw` and `outputs`, but
as a result of `~cache@1.0/read`: a result without a signer gets the node's
own unsigned HTTP commitment in place of the `lbry@1.0` one. Both forms are
checked from `raw`: decode it with the codec (`from`, type `transaction`),
which gives the unit with its commitment and ID, and compare its keys with
the reply's; or take the TxID from that ID and `GET /<TxID>`. Then find the
claim in `outputs` by `claim-id`.

An ID that no store has answers with status 500 after about 1 to 4 s, when
Arweave's miss fails.

## Stores

`config.json` gives the node's stores, in order:

1. its LMDB cache, `cache-mainnet/lmdb`;
2. the claim table, read-only LMDB (`claim-table`; `scripts/candidate.sh`
   takes it from `CANDIDATE_CLAIM_TABLE`);
3. `odysee-store@1.0` through `hb_store_device`, untrusted: IDs only, and only
   replies that have the ID read;
4. `peer-store@1.0` through `hb_store_device`, untrusted, with no `peers`, so
   it reads nothing until an operator lists some (see below);
5. `hb_store_arweave`, as the v0.11.1 kernel's default store list gives it.

`odysee-store@1.0` finds a transaction by its ID through the LBRY SDK. It
records each stream's descriptor ID when it serves the transaction, and each
blob ID when it serves the descriptor, under
`~odysee-store@1.0/descriptors/<ID>` and `~odysee-store@1.0/blobs/<ID>` in its
own `index-store` (the LMDB cache), as the SHA-384 in hex. A descriptor or blob
is found once the unit naming it has been read through that node. Its other
options: `lbry-proxy-node` (the SDK), `lbry-proxy-timeout` and
`lbry-proxy-retries` (5000 ms and 0 in `config.json`), `blob-node` and
`edge-token` (the blob node), `http-client`.

The legacy store comes before Arweave because it misses faster. Measured on
one node, three reads each, store by store and through the whole list:

| Read | Time |
|---|---|
| LBRY TxID through `hb_store_arweave` alone (miss) | 950, 960, 1650 ms |
| Arweave ID through `odysee-store@1.0` alone (miss) | 73, 89, 108 ms |
| LBRY TxID through `odysee-store@1.0` alone (hit) | 71, 71, 73 ms |
| LBRY TxID, Arweave before the legacy store | 995, 1076, 1990 ms |
| LBRY TxID, the legacy store before Arweave | 64, 87, 114 ms |
| absent ID, Arweave before the legacy store | 1087, 1332, 3540 ms |
| absent ID, the legacy store before Arweave | 956, 1002, 1043 ms |

So an Arweave ID that the cache does not have costs one SDK request, about
0.1 s, more; every legacy read (a video is a transaction, a descriptor and
its blobs) saves about 1 s or more.

## Reading through another node

A node without the legacy store reads the units from nodes that have them
with `peer-store@1.0`, a generic store device: a read of an ID asks each peer
in turn for `GET /<ID>` and gives the first reply that has the ID, with all of
its commitments. Behind `hb_store_device`, untrusted, the node serves only what
verifies with that ID. List the peers in the store's message:

```json
{
  "store-module": "hb_store_device",
  "ao-types": "atom=(\"store-module\")",
  "device": "peer-store@1.0",
  "access": ["read"],
  "peers": ["http://peer.example:8734"],
  "timeout": 10000
}
```

`timeout` bounds each request to a peer, in milliseconds. A peer may be any
HyperBEAM node; the device knows nothing of LBRY, and serves Arweave IDs,
ANS-104 items and `reference@1.0` messages the same way. A reply that does not
verify with the ID read, from a peer that changed a byte or a key or answered
with another message, is not found, is not kept, and the next peer is asked.

The `lbry@1.0` commitment crosses HTTP whole: `GET /<ID>` sends a message's
commitments in `signature-input`, and a commitment without a committer keeps
its key, which HTTP signatures derive from its `signature` (the native ID).
The kernel's own `hb_store_remote_node` does not serve the units on v0.11.1: it
asks `/~cache@1.0/read=<ID>`, whose reply has lost the `lbry@1.0` commitment
(as above), and keeps only signed commitments of what it receives
(`without_transport_commitment/3`). A fix for that store, on
`fix/remote-read-keeps-asked-commitment` in the kernel, is not in the beta
build.

A candidate node answers `/<ID>` of the page's manifest with the manifest's
index page, whose commitments do not have that ID, so a node does not read the
page from a peer. It serves the reads of a page that another node serves
(`?hb-node=`).
