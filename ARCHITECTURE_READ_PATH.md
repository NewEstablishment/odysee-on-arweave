# The read path, step by step

What executes when a browser asks this node for an Odysee video, with code
references. Traced against the running demo, not from memory.

Worked example, the request the demo actually issues:

```
GET /~cache@1.0/read?read=odysee%2Fmedia%2Fstream-id%2F0e1b0b33...%3A0
```

Paths below are relative to the repo root. HyperBEAM dependency sources are
under `_build/default/lib/hb/src`, shown as `hb/...`.

---

## Layer 1: HTTP to the resolver

| # | What happens | Where |
|---|---|---|
| 1 | Cowboy dispatches every path to one catch-all handler. The node's whole config rides in the Cowboy env, so config can hot-swap without restarting the listener. | `hb/core/http/hb_http_server.erl:235` |
| 2 | `init/2` answers OPTIONS with a CORS 204, otherwise reads the body and calls `handle_request/3`. | `hb_http_server.erl:400` |
| 3 | The full relative ref is rebuilt as `<path>?<qs>`. **Headers and query keys merge into one flat message**, AO-Core treats them as the same namespace. | `hb/core/http/hb_http.erl:917` |
| 4 | `from_path/1` percent-decodes, splits at the first depth-aware `?`, then splits the path on `/`. The `/` characters inside the encoded `read=` value survive as **one opaque store path**. This is why the store path must be a query value, not path segments. | `hb/core/resolver/hb_singleton.erl:170` |
| 5 | A browser GET has no `content-type`, so the wire codec is `httpsig@1.0`. | `hb_http.erl:927` |
| 6 | `dev_meta:handle/2` turns the singleton into an ordered list of executable steps. `~cache@1.0` parses to `{as, cache@1.0, ...}`. | `hb/preloaded/node/dev_meta.erl:86`, `hb_singleton.erl:137` |
| 7 | Node `http-extra-opts` merge in. The demo sets `cache-control => [no-store]`, without it the resolution cache pins mutable objects at constant addresses. | `dev_meta.erl:241`, `src/hb_odysee_node.erl:149` |
| 8 | `hb_ao:resolve_many/2` folds the steps. Stage 1 binds the device, stage 2 checks the resolution cache, stage 5 resolves `read` to `dev_cache:read/3`. | `hb/core/resolver/hb_ao.erl:244`, `:307` |
| 9 | `dev_cache:read/3` calls `hb_cache:read/2`, which walks the **ordered store list**: first success wins, `not_found` falls through. | `hb/preloaded/node/dev_cache.erl:24`, `hb/core/store/hb_store.erl` |

## Layer 2: the store facade decides what the key means

`hb_store_device:read/3` calls `hb_ao:raw` with `odysee-store@1.0`,
the key `read`, the configured store message and the request. Each of the
five remote entries selects a different `source`. The adapter returns
the answer unchanged because these paths require `trusted: true`.

In `src/dev_odysee_store.erl`, the first source, `odysee`, classifies the
key. Bare SHA-384 hashes address blobs, txids address transactions,
40-hex claim IDs need a locator lookup and `txid:nout` names an immutable
output. A fixture hit skips warming. On live reads, `read_live/4` routes
media through stream evidence before reassembly. SDK lookups use
`lib_odysee_client`. Native reads call helpers within the archive.
A store miss can still reach the four lower bases in order.

## Layer 3: evidence

- `dev_odysee_store_transaction` decodes the SDK transaction and checks
  the txid against the reversed double SHA-256. `lib_lbry_commitment`
  constructs a native commitment over `raw` and `txid`.
- `dev_odysee_store_claim_output` parses the selected output.
  `outpoint_evidence/5` attaches channel evidence for signed streams
  and falls back to generic claim evidence on a sourceless stream.
  Plain outpoint reads use `read_native_outpoint` and can omit attestation.
- `evidence_result/2` calls `hb_message:verify` with `ids` set to `all`,
  narrows to committed keys and writes locally. The verifier is `lbry@1.0`.
- `dev_odysee_store_bridge` reassembles media using the descriptor and
  SHA-384-checked blobs. The media response itself is a derived byte range.

## Layer 4: caching, addressing, response

`warm_addresses/5` writes live maps to the configured local store or local
scope. Only bare outpoints get shortcut links, including the original
`ao:` form when requested. `link_local/4` targets a commitment ID when
available. A link by outpoint alone does not establish a proof.

The HTTP response may encode values as headers, multipart fields or
bundled JSON. Check which commitments are present before relying on a
native proof. In the [read comparison](docs/store-device-validation.md),
the transaction response exposed `raw` and `txid` with an HMAC signature.
A reader can independently recompute the txid from the bytes. The node's
response signature over `hashpath` is separate from LBRY verification.
