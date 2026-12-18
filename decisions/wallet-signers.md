# Sign native writes with the account's wallet

## Decision

[Self-custody](self-custody.md) removed the Gateway Wallet. An account is a
wallet choice and its address, `{ provider, url?, address }`:

- `permaweb`: the PermawebOS extension, `window.permawebConnect`.
- `wander`: Wander, `window.arweaveWallet`.
- `web`: the PermawebOS web wallet (`@permawebos/web-wallet`, vendored),
  embedded from `https://permawebos.arweave.net/` or the tab's `web-wallet`
  parameter, which the tab keeps as it keeps `hb-node`.

Signup defaults to the PermawebOS extension if present, else Wander, else the
web wallet. An account saved
without a wallet is forgotten. The profile hint grants no authority: on login
the wallet's active address must own the exact verified channel, and another
active address (`walletSwitch`, or the web wallet's `activeAddress` event)
is an account switch. Never fall back to another signer on denial, a missing
method, a switch or a failed check.

`ui/util/walletSigner.ts` owns writes; see
[where a write goes](stock-writes.md#where-a-write-goes). The page checks
every item the wallet returns against the copy it asked for: tags, data,
signature, and the account as owner. An account's address is the base64url
SHA-256 of its public key: the RSA modulus (type 1) or the compressed
secp256k1 key (type 3, from its 65-byte owner), as `ownerAddress` in
`nativeMessageVerification.ts` derives it. The node names a type-3 committer
`uri-did-pkh-eip155-1-0x…`; reference queries use that committer, ownership
checks the address.

Use `ao-data-key=body` for comments, the default ANS-104 data field for
file bytes, and tags for indexed fields. ANS-110 [requires an asset type and title](https://github.com/ArweaveTeam/arweave-standards/blob/master/ans/ANS-110.md).
Use the media category on upload roots and retain the identifying schema.
A duplicate lower-case `type=upload` would turn the two tags into a single
multi-valued field and break equality. Keep historical and revision records
readable.

The sections below record the beta's experiments.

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
connection. A missing method must never trigger a payment or another signer.

## arweave.app

Dropped: its connector signs text alone, so it cannot sign video with the
account's key.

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
