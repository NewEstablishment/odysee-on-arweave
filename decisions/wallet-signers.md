# Sign native writes with the selected wallet

## Decision

Keep Gateway Wallet as the default. Give each signed-in profile one signer.
The profile hint can remember provider, address and a user-entered HTTPS web
wallet location. It grants no authority. The signer must independently return
the same address as the exact verified channel commitment on login. Browser
signatures go through the injected or connected wallet. Never fall back to the
cookie on denial, unavailable API, wallet switch or verification failure.
Keep the payment connection and hosted-wallet export out of this path.
See the [inventory and wallet API sources](../docs/wallet-inventory.md).

Use `signDataItem` for browser writes. Send the signed ANS-104 bytes unchanged,
without credentials, to the serving node's `/~bundler@1.0/item`. The exception
is video bytes, sent signed to `//id?committers=all` for local storage.
The browser derives the item ID from SHA-256 of its signature and the address
from SHA-256 of the RSA modulus. Require a matching receipt and an exact
verified commitment. Use `ao-data-key=body` for comment text and file bytes,
and tags for indexed fields. ANS-110 [requires an asset type and title](https://github.com/ArweaveTeam/arweave-standards/blob/master/ans/ANS-110.md).
Use the media category on upload roots and retain the identifying schema.
A duplicate lower-case `type=upload` would turn the two tags into a single
multi-valued field and break equality. Keep historical and revision records
readable. The web connector accepts a runtime HTTPS URL, including a path.
No default wallet origin or transaction is pinned.

Gateway keeps stock `cookie@1.0` and `auth-hook@1.0` RSA-PSS/SHA-512 signing.
A clean node gave HTTP 404 to the base build's signup and all three direct
Chromium requests for comment, media and upload metadata on
`//id?committers=all&%21`. The cookie hook ends the sequence with a set-cookie
step, which needs a map. Resolve `//commitments?%21` with `accept-bundle: true`.
The response keys are folded to lowercase. Hash the decoded signature to
recover the case-sensitive ID. Read the session signer via same-origin
`/~secret@1.0/commit/committers`, without exporting keys, minting an identity
on login or depending on the application preference device. A stock
HTTPSig alone cannot enter the ANS-104 queue. Keep Gateway writes local
under that contract. Stock hosted-wallet persistence is a node concern.

## Wire experiments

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

Changed three details after tracing the actual decoder and session code.
Derive the Gateway ID from the signature because of key folding. Check
the active address and returned item's owner on every browser write because
profile hints survive reloads and the wallet can change mid-prompt. Treat
PermawebOS as a distinct injection and check signing capability before
connection. A missing method must never trigger a payment or Gateway write.
