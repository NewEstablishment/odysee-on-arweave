# The read path, step by step

What executes when a browser asks this node for a legacy transaction by its
ID, with code references. Descriptors and blobs take the same path.

```
GET /MLIQTPszMk9gwbiYztriTZBCMyCXc2jo9EwWZJY3jFc
accept-bundle: true
```

Paths below are relative to the repo root. HyperBEAM dependency sources are
under `_build/default/lib/hb/src`, shown as `hb/...`.

---

## Layer 1: HTTP to the cache

| # | What happens | Where |
|---|---|---|
| 1 | Cowboy dispatches every path to one catch-all handler. The node's whole config rides in the Cowboy env. | `hb/core/http/hb_http_server.erl` |
| 2 | The path is a single ID, so the node reads it from its stores with `hb_cache:read/2`; no device runs on the result. | `hb/core/resolver/hb_singleton.erl`, `hb/core/resolver/hb_cache.erl` |
| 3 | `lookup/5` reads the local stores first (the LMDB cache, the claim table), then the others in order. | `hb_cache.erl` |

## Layer 2: the legacy store

| # | What happens | Where |
|---|---|---|
| 4 | `hb_store_device` asks `odysee-store@1.0` to `read` the ID, with the store message as its base. | `hb/core/store/hb_store_device.erl` |
| 5 | The device looks the ID up among the descriptor and blob IDs that it recorded, then asks the SDK for the transaction with that display-order txid. An unknown txid is not found. | `src/dev_odysee_store.erl`, `src/lib_odysee_client.erl` |
| 6 | `lib_lbry_commitment:transaction_message/1` parses the bytes, decodes each claim output and gives the message one `lbry@1.0` commitment named by the txid. The device records each stream's descriptor ID in its `index-store`. | `src/lib_lbry_commitment.erl` |
| 7 | `hb_store_device` keeps only committed keys and only a reply that has the ID read, with commitments that verify (`hb_store_remote_node:has_id/3`, which calls `lbry@1.0`'s `verify`). | `hb_store_device.erl` |

## Layer 3: response

The reply carries the commitment in `signature` and `signature-input`
(`alg="lbry@1.0/transaction"`), with `raw` and `outputs` in the multipart
body. A reader loads `lbry@1.0` and calls `hb_message:verify/3`, which
re-derives the whole unit from `raw`. A path through a device, such as
`/~cache@1.0/read`, answers with the same keys but the node's own commitment
in place of the `lbry@1.0` one; see [LBRY units](docs/lbry-units.md#reads).
