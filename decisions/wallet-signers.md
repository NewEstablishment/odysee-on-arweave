# Sign native writes with the selected wallet

## Decision

Keep Gateway Wallet as the default. Give each signed-in profile one signer.
The profile hint can remember provider, address and a user-entered HTTPS web
wallet location. It grants no authority. The signer must independently return
the same address as the exact verified channel commitment on login. Browser
signatures go through the injected or connected wallet. Never fall back to the
cookie on denial, unavailable API, wallet switch or verification failure.
Keep the payment connection and Gateway Wallet export out of this path.
See the [inventory and wallet API sources](../docs/wallet-inventory.md).

Use `signDataItem` for browser wallet signatures. Send the signed ANS-104
bytes unchanged and without credentials. Wallet-signed metadata goes to the
serving node's `/~bundler@1.0/item`. Store [video and disposable-key
items](hls-video.md#where-the-signed-items-go) through the local ANS-104
codec to keep them out of the dispatch queue. Both paths use the
[default stores](stock-writes.md#default-stores-on-the-merged-candidate).
The browser derives the item ID from SHA-256 of its signature and the address
from SHA-256 of the RSA modulus. Require a matching receipt and an exact
verified commitment. Use `ao-data-key=body` for comments, the default ANS-104 data field for
file bytes, and tags for indexed fields. ANS-110 [requires an asset type and title](https://github.com/ArweaveTeam/arweave-standards/blob/master/ans/ANS-110.md).
Use the media category on upload roots and retain the identifying schema.
A duplicate lower-case `type=upload` would turn the two tags into a single
multi-valued field and break equality. Keep historical and revision records
readable. The web connector accepts a runtime HTTPS URL, including a path.
No default wallet origin or transaction is pinned.

Gateway signup uses `GET /~secret@1.0/generate?persist=client`. The browser
keeps the key in an HttpOnly cookie. Verify the owner on either host with
`POST /~secret@1.0/commit/committers` and an empty JSON object. Use
[the explicit subject commit](stock-writes.md) to sign and store each
message. Use its case-sensitive commitment ID for JSON and resolve the
signed ID in the same sequence for multipart bytes. Both wallets use
cache device reads, including verification and the exact committer.
See [the merged probes](stock-writes.md#selected-wallet-transport) for
the node settings and the publication experiment.

## Original wire experiments on a plain host

Unmodified v0.11.1, revision `acb90b1`. Cookie hook only on `!` or
authorization, `auth-hook-commit-key=commit-stage`, `store-all-signed=true`,
`match@1.0/index` on cache writes, LMDB and read-only `cache-mainnet/http`
in both store and match-index. No application device. Both probes omitted
the cookie and the commit flag. Responses requested JSON.

- `POST /~bundler@1.0/item`, `Content-Type: application/ans104`, raw type-1
  data item. HTTP 200, matching ID. The bundler verifies, writes the item
  and an empty bundle reference to local cache, flushes and enqueues it.
  `GET /<id>` with the same Accept media type reproduced the entire input
  byte-for-byte. JSON showed normalized keys plus exact case and order in
  `commitments[id].original-tags`. A second probe verified comment body,
  target selector and Unicode. `GET /<id>/verify?commitment-ids=<id>` was true.
- `POST //id?committers=all`, empty body, `name: http1797122755667`,
  `type: channel`. Label `comm-` plus lowercase ID. Signature-Input is
  `<label>=("name" "type");alg="rsa-pss-sha512";keyid="<did>";public-key="<n>"`.
  Sign the following three lines joined with LF, without a trailing LF,
  using RSA-PSS/SHA-512 with a 64-byte salt. Signature is `<label>=:<base64>:`.
  `<did>` is the stock untyped address label and `<n>` the base64url modulus.

  ```text
  "name": http1797122755667
  "type": channel
  "@signature-params": ("name" "type");alg="rsa-pss-sha512";keyid="<did>";public-key="<n>"
  ```

  HTTP 200 with precomputed ID `3NzYIltZU6SqVpwduikU9_-MIAKpUOCCKsuOIcZkeiQ`.
  The HTTP server writes verified inbound messages to `cache-mainnet/http`.
  The same headers to the bundler returned 400, `invalid-item/unsigned-item`.
  Signing an HTTP request alone would require another signature for publication.
- Both IDs are base64url SHA-256 of signature bytes. Both were readable,
  verified and indexed by `POST /~query@1.0/only` with selectors plus
  `only` listing their names. Reading the cache inside the running VM and
  calling `hb_message:signers/2` gave one DID per item. Decoded addresses
  were `goEVguasABqUtq4PAU_PMgbzlI1HJzbPHTA8K7Xv9L4` for the first
  ANS-104 probe (`lCqKsv_XI2ogolDoWKzVVL_p9E49jLU464M5D6vosBU`) and
  `-8IrUb14wiNoiyRh__AyhDs5GLu3NJPPk0JKZ_DzeNw` for HTTP.

## Separate design review

Check the active address and returned item's owner on every browser write because
profile hints survive reloads and the wallet can change mid-prompt. Treat
PermawebOS as a distinct injection and check signing capability before
connection. A missing method must never trigger a payment or Gateway write.

## Implementation review of arweave.app

The [published wallet](https://github.com/jfbeats/ArweaveWebWallet/blob/master/package-lock.json)
pins connector 1.0.2 and its [RPC validation](https://github.com/jfbeats/ArweaveWebWallet/blob/master/src/functions/JsonRpc.ts)
calls the package verifier. Running that verifier gives true for a string and
false for a byte array, even though the current connector source has wider
types. Use exact UTF-8 strings for messages. The wallet may add an anchor.
Reject changed tags, payload, recipient, signature or owner.

For this connector only, sign single-file video bytes with a fresh,
nonextractable WebCrypto key in the tab. For all browser wallets use the
same mechanism for HLS pieces and video thumbnails. The user signs the
playlist as text and the upload record that binds the immutable media and
thumbnail IDs. The disposable committer has no profile authority. Reject
other binary attachments that require a signature from this web wallet.
Never use an existing cookie to cover a missing signing capability.

## Payload size review

A 959-byte clip passed with `ao-data-key=body`. A 102,400-byte probe returned
HTTP 400 with invalid commitments. The stock codec promotes a renamed field
above 3,072 bytes to a nested message on reconstruction. Using default data
returned HTTP 200 and the original bytes on both routes. Verified in Chromium
with an 80,782-byte clip. Profile revisions use the raw payload for long bios.
Store short upload descriptions as ANS-110 Description and longer ones under
`ao-data-key=description`. An upload with 4,420 bytes of plain data passed
signature verification but lost its metadata in the base JSON reader, which
unwraps a top-level `data` as a response envelope. Leave that reader to the
parallel read-path work. Reject oversized renamed fields before signing
instead of accepting an unreadable write. Browser comments and upload
descriptions have a 3,072 UTF-8 byte ceiling on this branch.
