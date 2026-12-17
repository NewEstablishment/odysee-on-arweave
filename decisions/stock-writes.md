# Signed writes on HyperBEAM v0.11.1

## Where a write goes

The page uses the same stock device paths on plain and named hosts.
For metadata it reads the bundler origin from the node's
`GET /~meta@1.0/info/bundler-ans104` and reuses a valid answer for that node
until reload. A missing or invalid origin stops the write before signing.

1. Browser wallets sign ANS-104 items locally. Gateway Wallet
   signs the JSON or multipart `payload` with the wallet cookies and
   `Accept: application/ans104` at
   `POST /~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,no-store`.
   The node's `commitment-device` is `ans104@1.0`.
2. The page posts the signed item without cookies to the node's
   `/~relay@1.0/call?relay-path=<target>&relay-method=POST&content-type=application%2Fans104`.
   The page URL-encodes the full target `<bundler-origin>/~bundler@1.0/tx`.
   It sends `Content-Type: application/octet-stream` and `Accept: */*`.
   The relay posts the item itself as `application/ans104` so the bundler
   can charge its signer. The page requires a successful response whose
   `id` header matches the base64url SHA-256 of the signature.
3. The page posts the same bytes without cookies to the node's
   `/~ans104@1.0/deserialize&cache-control=no-cache,store` with
   `Content-Type: application/octet-stream` and `Accept: application/json`.
   The returned `commitments` map must contain the item's own ID with
   `commitment-device` equal to `ans104@1.0`. This also works for references,
   where resolving `/id` follows the reference to its value.

A 402 stops the save with the free allowance message. The page never
repeats the signature or relay automatically. Only the local store retries,
after 250 ms and then 750 ms. If all three attempts fail, the page tells
the user to contact the node operator with the item ID. The bundler pays
for L1 and sets its own allowance policy.

* **HLS.** The wallet-signed M3U8 and upload record follow the metadata steps.
  A one-time key signs the initialization and media pieces. A generated
  thumbnail uses a separate disposable key. All disposable signatures
  stay on this node.
* **Video.** The page posts signed bytes as `application/octet-stream` to
  `/~ans104@1.0/deserialize&cache-control=no-cache,store/id&committers=all`.
  Gateway uses the multipart commit for whole videos with `no-cache,store` followed
  by `/id&committers=all` in the same request. Both return the ID in
  `body`. Neither forwards or queues bytes, including one-time-key items.

## Original subject commit experiment

At signup, fetch `GET /~secret@1.0/generate?persist=client` with credentials.
On a fresh origin the response includes a wallet address and two Secure,
HttpOnly cookies. Keep both on the same origin. The node handles key material
on each authenticated request. Sign-out hides the profile. A second signup
with those cookies reuses the wallet. Clearing them loses access to the key.
No migration of operator-held wallets is included.

```http
POST /~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store
Accept: application/json
Accept-Bundle: true
Content-Type: application/json

{"payload":{"type":"channel","name":"example"}}
```

`dev_message:commit/3` (line 303) selects the subject and calls the specified
commitment device. Transport fields, credentials and the outer request's
device stay outside the signed payload, including on a name host.
The returned message has a `commitments` map. Exclude the transport signature
covering only `hashpath` and require exactly one committer with a 43-character
base64url commitment ID. For a single commitment its key is the signed ID
(`dev_message:id/3`, lines 147–177). Multiple commitments would require the
aggregate ID, so the reader rejects ambiguous replies. An exact cache read
by ID and verification establish ownership.

The commit stage requests `no-cache,store`. The node-wide HTTP `no-store`
override took precedence over the request in `hb_cache_control`. Removing
that override lets this stage persist its result in the indexed primary
store. With just `store`, posting identical payloads under two wallets
returned the first wallet's signature twice. With lookup disabled the two
IDs differed and both cached committers matched their own addresses, both
sequentially and concurrently on each host. An ordinary request with no
store directive did not persist the result.

For media use multipart form data with one file named `payload`. Append
`/id&committers=all` to the commit stage to avoid downloading the file a
second time. The scalar JSON response carries the ID in `body`. Using that
last stage on every message would dispatch `id` to a reference's value.

## Stock probes

The pinned kernel was `acb90b1419a427543cd46a1f4c05dd45a20b6801`. The
four-entry patch status reported stock for every entry before removing
the two application workarounds. The dependency had a clean Git diff.
The request hooks were rate limit, auth with the stock cookie provider,
name, manifest and blacklist. The name resolver mapped `writes.localhost`
to the same manifest. The Basic control used stock default authentication.
All keys were temporary. Search used the read-only proxy on port 19559.

In this table `C` is the POST path above through `secret@1.0`, before the
cache directive. `R` is `/~cache@1.0/read?read=<ID>`. Unless marked GET,
requests used POST. Sign, store and ID describe the submitted object, in
that order. The hook cases used a unique channel name and checked
`POST /~query@1.0/only` by name plus exact cache read. A page response
means the manifest index. The ID column requires a usable signed ID in
the reply. A hook wallet and the generated client wallet are different.

| Request | Plain host | Name host | Signs / stores / gives ID |
| --- | --- | --- | --- |
| Default Basic, `//id?committers=all&%21`, anonymous | 401 challenge | 401 challenge | no / no / no |
| Same, Basic test credentials, channel fields in headers | 200 ID in body, R 404 | 200 page | yes / no / plain only |
| GET `/~secret@1.0/generate?persist=client` | 200 address and cookies | same | sets up wallet only |
| Cookie hook, `//id?committers=all&%21`, fresh or with cookies | 404 not_found | 200 page | hook / yes / no |
| `//?%21` | 307 redirect | 200 page | no stored subject or ID |
| `//commitments?%21` | 200 lowercased key and cookie | 200 page | hook / yes / no |
| `//commitments/keys?%21` | 200 lowercased ID, R 404 | 200 body and content-type keys | hook / yes / no |
| `//committers?%21` | 200 committer DID | 200 empty map | hook / yes / no |
| `/~message@1.0/id?committers=all&%21` or `/~message@1.0/commitments?%21` | 404 | 404 | hook / yes / no |
| `/~message@1.0/commit` without device or subject | 500 | 500 | no / no / no |
| `/~cache@1.0/write` with wallet cookies | 403 not_authorized | 403 | no / no / no |
| `/~secret@1.0/commit` | 200 signed request including transport fields | 200 also includes manifest data | yes / no / commitment keys for the enclosing request |
| `/~secret@1.0/commit/id?committers=all` | 200 ID, R 404 | same | yes / no / yes |
| `/~secret@1.0/commit&cache-control=no-cache,store` | 200 signed request, R 200 | 200, includes extra manifest data | yes / yes / enclosing request |
| Same, append `/id&committers=all` | 200 ID, R 200 | same | yes / yes / enclosing request |
| C with JSON payload | 200 signed message, R 404 | same | yes / no / yes |
| C, then POST signed payload and selected commitment to R | 200, GET R 200 | same | yes / yes with inbound store configured / yes |
| C with `&cache-control=store` | 200 signed message, R 200 | same | yes on miss / yes / yes, can reuse prior signer |
| C with `&cache-control=no-cache,store` | 200 signed message, R 200 | same | yes / yes / yes |
| Same, append `/id&committers=all` on a channel | 200 ID, R 200 | same | yes / yes / yes |
| Same suffix on a reference with missing value | 404 | 404 | commit succeeds, no reference ID from final stage |
| C with `&cache-control=no-cache,store`, multipart file, append `/id&committers=all` | 200 ID, exact bytes | same | yes / yes / yes |

The Basic control used a header-encoded request. Sending the credentials
only in headers alongside a JSON message gave 401 on both hosts. The HTTP
codec decodes that message from the body. The cookie hook persists signed
stages before finalizing the reply (`dev_auth_hook.erl` lines 154–170).
`dev_cookie_auth:finalize/3` appends a cookie-setting `set` step, which
cannot decorate a binary ID. An existing client cookie did not make this
hook sign with the client-held key. The page uses the explicit secret
commitment device without a commit flag or an application request hook.

The two-POST experiment worked for ordinary messages with
`store-all-signed` and the inbound filesystem store in the read stack.
`hb_http_server.erl` line 1652 stores verified inbound messages in
`cache-mainnet/http`, a different location from the application's LMDB
store. Reposting a signed reference returned 404 even when a later exact
GET found it. The single commit works with the normal indexed store and
returns the signed subject to the caller.

## Verification and persistence

At `dev_secret.erl` line 302 the request selects persistence. Both hosted
modes keep keys on the node and the in-memory mode loses them on restart.
The client case at line 392 returns the wallet cookie. No operator key store
or new default is required. The reference device delegates operations on
a reference to its current value. For an unavailable value, direct verify
returned 404 and overriding the record device returned false.

Read the exact init or set with GET R and JSON bundling, keep its own
`commitments[ID]` and POST `{"message-subject":"record","record":...,"ids":"<ID>"}`
to `/~message@1.0/verify`. This preserves the record's signed device field.
Both hosts returned 200 true even with an unavailable referenced value.
Changing its timestamp returned 400 on each. Ordinary messages use
`/~cache@1.0/read/verify?read=<ID>&ids=<ID>`. A bare ID on the name host
served the page instead of the requested object.

## Duplicate asset in the UI store

A profile upload can have the exact same bytes and content type as a
file in the manifest. This happened with the 4,697-byte channel image
used in the profile test. With the read-only UI store first, both signed
IDs returned the right PNG bytes but the hydrated commitment set came
from the unsigned UI copy. Verification returned false. Moving the
indexed writable LMDB store before the UI store made both existing
IDs verify under their own signers without rewriting either object.
Keep the UI store read-only. Its manifest still served both hosts.

## Chromium evidence

The baseline was the branch point `1f94232` with all four patches applied
and the original application hook. The two later commits through `21364b4`
added a runner and rehearsal only. Their new rehearsal still consumed the
old response format. I kept those new files out of this branch and prepared
a separate diff for that runner. The browser application, config and device
sources were identical at both candidate revisions.

Each fresh Chromium context drove the signup form, comment box, Follow
button and profile editor against a local fixture channel and upload. The
test checked the visible comment and follow state, reloaded the editor to
check both the signed-in profile ID and saved title, restarted the node
with the same stores, then reloaded, saved another edit and reloaded again.
The owner was read independently by POST to `/~odysee-preference@1.0/owner`
with the same browser cookies. For each row the returned ID was used in
`GET /~cache@1.0/read?read=<ID>` with JSON bundling. The read returned 200
and the decoded `commitments[ID].committer` equalled the address listed
for that run. No wallet key or cookie appears in this evidence.

The candidate page used `POST //id?committers=all&%21`. Stock used the
signup GET and JSON POST shown above. Every recorded POST returned 200.
For stock I also re-read and verified all 16 writes after restart, including
the automatic encrypted preference snapshot and reference on each host.
The stock edit also uploaded a PNG as multipart data with the ID suffix.
I compared the stored bytes with the source file, checked the saved avatar
ID on both revisions, and checked the decoded preview after each reload.

### Candidate on localhost

`http://localhost:19540/6dfiMAm1F_6E3cbzvblKXzQVHKNMUFxm4JhAgjFSCwQ`

Wallet `n8q7bT-4Dpd-3seLLalDRRv5MUYKSVZcM-gbOx2dB3o`

| Action | Signed ID | Selected fields from the cached message |
| --- | --- | --- |
| Signup | `tZ3OOt0YtKTEhmZfC9IpM4fk8sXGqSZgjytw53lItVs` | name `user-1797124200415p` |
| Comment | `TrZePUHiyDem6zsmfHtp6NlZxZ6ujHUJQ_ifRy8laF0` | body `Comment user-1797124200415p` |
| Follow | `BO-y_um0vAE-AG3XhKmeXWRUuay0QNNZuJoPkD7haos` | operation `follow` |
| Edit | `tI6IYGwhiAwFF7jQdfqXNRV-nxp_M7_8K3AGHLZIrhE` | title `Edited user-1797124200415p` |
| Edit after restart | `tc_5sjQfLepc9EIjyavp-VIn48DfdRpeH2nDb9LRW8Q` | title `Restart user-1797124200415p` |

### Candidate on writes.localhost

`http://writes.localhost:19540/`

Wallet `1sQTj07i7WiAJesvtlnwLFvuXWFwWIVNiHcYU6RTJxQ`

| Action | Signed ID | Selected fields from the cached message |
| --- | --- | --- |
| Signup | `iCxmeiVJGw2Zoya7OCsKWU32-ibT8brxNgTnrNBbTE0` | name `user-1797124179636n` |

The page stayed on signup with “The new HyperBEAM account could not be verified against this browser session.” A bare ID returned the manifest index. Later steps were unreachable.

### Stock on localhost

`http://localhost:19541/r4Nhxy0X4s3jf1a0_o5aZMCKs5kJEEFzySOLnvJNg9c`

Wallet `-D6cgF-tV4FoVkHHqJcFZ9aHw0njd48Ya70JPUmSi2A`

| Action | Signed ID | Selected fields from the cached message |
| --- | --- | --- |
| Signup | `UYW26lQ1VC0jEw7jM75zM9FQRlbJkW4cR78OJrGB-sc` | name `user-1797125803580p` |
| Preferences | `uu1bTPWL3G6irW_dygikPGW_xG8ieQssWplgSC69Rfc` | schema `odysee-preferences@1.0` |
| Reference | `HTJCizLypuRHahG1shc9-msKOMj7DmMmJXrdaRAslp0` | reference-value `uu1bTPWL3G6irW_dygikPGW_xG8ieQssWplgSC69Rfc` |
| Comment | `JwcV2RG20wXWG7LUrrJQNam-9lcrAmPJvBClfalZ9B4` | body `Comment user-1797125803580p` |
| Follow | `tDuXek3HNb0ymbTicnvHWCAqILqTGrvh5ZKHOAYEteQ` | operation `follow` |
| Avatar | `8wzL-7JMjSEFB1DzbrUX8P58gWMURg69E2PpmK14IGQ` | content-type `image/png` |
| Edit | `xStVb5nfdvTZ2iK_65NMYUwQABlAG1-6nhVHw46PWuM` | title `Edited user-1797125803580p` |
| Edit after restart | `tC6xNDkl9tz95IreJxyRkq7vofv0YiKjXXGeSmnvuQQ` | title `Restart user-1797125803580p` |

### Stock on writes.localhost

`http://writes.localhost:19541/`

Wallet `NpnXryvCsR6jzLQi4xvarER5X0YpP4VlTqYHQcooTdY`

| Action | Signed ID | Selected fields from the cached message |
| --- | --- | --- |
| Signup | `5frGyNXiVkNxE9GJcWm2x6dkOS6dGviva4ox-wYeyuI` | name `user-1797125803579n` |
| Preferences | `o6PPK6foSn2hsMPiUBl1A4VzUSBB5wDzD-xqDE1TTtY` | schema `odysee-preferences@1.0` |
| Reference | `APHVg5RPR9-jvzyKwZFIdqB18WY0LVV5GmGbdHSAYqY` | reference-value `o6PPK6foSn2hsMPiUBl1A4VzUSBB5wDzD-xqDE1TTtY` |
| Comment | `4O5dbn0pqc4Ea4UJi-dyWDXlIQGQXGCA8RWc16EgbQ8` | body `Comment user-1797125803579n` |
| Follow | `R6lzfHHrEgWZi8jbpS2xqvtrhnnoVwoulbiJL3OtuPQ` | operation `follow` |
| Avatar | `QQq2-5nf_x-_9PTFPcib7u1wOEdvXp7ymC6LJd899Ho` | content-type `image/png` |
| Edit | `qsHzrTrLP4RsLRA0vXNZWoM40zAiSoR_4eTDZIQzT5o` | title `Edited user-1797125803579n` |
| Edit after restart | `MI36C77U03t-bR_kBUypHDiJGqSaA5CWeqTVC8veC2Q` | title `Restart user-1797125803579n` |

Two additional Chromium multipart writes returned IDs for the exact
`image/png` bytes `AQIA_w` on both hosts, with the generated wallet as
committer. A separate local two-file manifest publish also fetched its
index back byte for byte.

## Validation

The device runs used `HB_PORT=19543 rebar3 device test -m` with the
application's declared device roots, including the original hook on base.
The helper runs used `rebar3 device test --with-core -m hb_odysee_node`
on 19546 (base source archive) and 19545 (stock). Counts below are from
the EUnit summaries.

| Check | Candidate | Stock |
| --- | --- | --- |
| Application devices | 66 passed | 65 passed, one hook test removed |
| Node helper | 4 passed, 5 failed | 6 passed, 3 failed |
| `pnpm run check` | 0 errors, 6 warnings | 0 errors, 6 warnings |
| `pnpm run typecheck:tsc` | pass | pass |
| `pnpm run test:static-manifest` | 18 passed | 18 passed |
| `pnpm run build:manifest` | pass | pass |

Both helper runs failed `skeleton_blob_serves_and_addresses_test`,
`skeleton_transaction_serves_test` and `skeleton_tampered_source_is_not_served_test`.
Only candidate failed `upload_video_roundtrip_test` and
`channel_profile_and_listing_test`. The stock cookie integration scripts for
comments, reactions, subscriptions, preferences and playlists all passed.
The range changes stayed out of the node. Playback, public deployment and
cross-browser wallet recovery were outside this check.

## Selected wallet transport

The [default store results](#default-stores-on-the-merged-candidate)
supersede the video route, store order and legacy lookup in this section.

Merge with `37b91b2`. The page calls `WalletSigner.write` in
`ui/util/walletSigner.ts` for both files and records. Signup alone asks
for a client wallet. On both hosts, `POST /~secret@1.0/commit/committers`
with JSON `{}` and those cookies returned 200 with one DID in field `1`.
Its decoded address matched the address from generation. Both this check
and the explicit subject commit above work under the name hook.

The original wallet experiment used a separate commit-stage key and
indexed both LMDB and the HTTP store. Keep the cookie hook on authorization
or `!`, `store-all-signed`, and `match@1.0/index`. Drop the stage key
and the forced HTTP no-store directive. Only the primary LMDB needs
indexing. It receives Gateway commits and the bundler's accepted items.
Keep it ahead of the UI store. Read verified signed HTTP input from
`cache-mainnet/http` as well. The HTTP server fixes this path relative
to its working directory, so the launcher leaves it unprefixed. Nodes in
one checkout share this inbound store even when their other stores differ.

Browser wallets post signed ANS-104 bytes without credentials. For video
the signer already knows the item ID. Ingress stores the verified item
before the device runs, so asking the cache for that item's signed ID
both checks visibility and avoids echoing a video.

| POST with ANS-104 bytes | Plain | Named |
| --- | --- | --- |
| `//id?committers=all` | 200 signed ID | 200 index HTML |
| `/~message@1.0/id?committers=all` | 200 different ID | 200 different ID |
| `/~cache@1.0/read/id?read=<ID>&committers=all` | 200 matching body | 200 matching body |
| `/~bundler@1.0/item` for records | 200 matching id | 200 matching id |

The page reads signed records and verifies the selected commitment via
the cache. For playback select `read/body?read=<ID>` for Gateway bytes
and `read/data?read=<ID>` for ANS-104. A ranged read of the whole message
returned a 46-byte link. For historical claims, cache JSON can omit an
unsigned LBRY commitment. When the transaction and output hash to the
requested ID, read `<ID>/commitments/<ID>` through the same cache before
classifying the claim. Otherwise a homepage claim can be mistaken for
a native record and rejected for lacking a wallet signature.

### Can Gateway sign a bundler item?

Yes, with the **node-wide** `commitment-device` set to `ans104@1.0`.
The original baseline used the stock HTTPSig default on a disposable
node, with both Arweave routes and the outbound bundler pointed at a
loopback 503 listener. The local bundler held all items.

The requests below used the signup GET and JSON POST above with
`{"payload":{"type":"channel","name":"item-probe"}}`. The JSON responses
are summarized by the subject commitment. No cookies or key material
are recorded. The POST path in the first row is the full subject commit
shown at the top of this note.

| Default node request | HTTP result |
| --- | --- |
| Subject commit, accept JSON | 200 `httpsig@1.0` ID `kDLDdbrNA-AsuZwv7Q9iVQaQyY3jLXU1Pm_j9wSn50A`, exact verify true |
| Append `&type=ans104`, `&type=ans104@1.0` or `&secret-commitment-device=ans104@1.0` separately | 200 `httpsig@1.0` each |
| `POST /~secret@1.0/commit&commitment-device=ans104@1.0` or `POST /~secret@1.0/commit&type=ans104` | 200 `httpsig@1.0` over the outer request including host and payload |
| Subject commit with `Accept: application/ans104`, or GET its cache ID with that accept header | 200, 1,223 bytes. The encoded item has no valid ANS-104 signature |
| `POST /~bundler@1.0/item` with the returned binary and `Content-Type: application/ans104`, or JSON `{"bundler-subject":"record","record":<signed subject>}` | 400 `invalid-item`, details `unsigned-item` |

`dev_message.erl:303–313` uses the request's commitment device to select
the signer. `dev_secret.erl:453–485,664` supplies the cookie key and calls
`hb_message:commit/2`, which reads the codec from node options at
`hb_message.erl:481–490`. Changing only that option on the test node gave
the following results for wallet `poxhYdSvwAP_6OEJGCmcFg6HTBZNJjH8DQH2nTrQVNg`.

| Request | HTTP result |
| --- | --- |
| Subject commit with `Accept: application/ans104` | 200, 1,075 bytes, valid ANS-104 item `TOB2rm9CLXkIQVO8avsiR3U75_iPVfV1mnSfonUeWQg` |
| POST those bytes unchanged to `/~bundler@1.0/item` as `application/ans104` | 200, same `id`, timestamp `1797126671018` |
| Subject commit with JSON response, then `GET /~cache@1.0/read?read=m3VqjHBZrYCK0MhsmSxVBFPGcqrfnJRXws3VrJdVb_A` accepting ANS-104 | 200 `ans104@1.0`, then 200, 1,075 bytes |
| POST those bytes unchanged to the same device | 200, same `id`, timestamp `1797126670934` |

Both item signatures verified independently, both RSA owners hashed to the
cookie address, and both cache readbacks were byte-identical with exact
verify true. This experiment covers a channel subject. Changing the node
default also affects other commits. No publication flow or configuration
change for that option is included.

For the original HTTPSig record, `hb_client_remote:upload(Msg, Opts)`
returned `{ok,[{error,no_httpsig_bundler}]}` on the default node.
`hb_client_remote.erl:102–109` can POST the signed message to `/tx` on
a configured `bundler-httpsig` service. Stock supplies no such endpoint.

### Merged Chromium evidence

`scripts/candidate.sh start . 19545` served the manifest at its ID and at
`writes.localhost` through the stock local-name resolver. Only
`hb-http-single-range` and `dev-cache-forward-range` were applied. The
request hooks were rate limit, cookie auth, name, manifest and blacklist.
The test used `CANDIDATE_MEILI_URL=http://127.0.0.1:19559` for the read-only
proxy and directed `bundler-ans104` and `arweave-routes` to port 19558 for
this run. The outbound listener saw zero requests. The generated limits
were 100000000 items, 1000000000000000 bytes, 4000000000 ms idle and
4000000000 ms dispatch delay.

The twelve-step check compared the signup address with the profile's
committer. It fetched each signed ID through the cache without credentials,
checked that same signer and exact verification, and compared the stored
video with the file. All seven responses per host supplied their own IDs.

| Gateway write | Plain | Named |
| --- | --- | --- |
| Address | `7A50DZjd2xW6Xri9LGnsw34a1i91pmSlD8YjqIGSJsA` | `IuC_bpjYc5TWBts7wrOk5Gdn-RsTHh27jY9ccfpduqI` |
| Signup | `H2KWiv6dPK-wPE2AOvlyMJfbsG1ncuM0L8ndDPCONI4` | `l74BXvxh-WgKaqmuc-XCTaUjXOuQ-8IyPezlxDypVEs` |
| Profile edit | `V-3HbwkEHU1of4gK1ut8cfRTYqqpVKmy1kPM932cwjw` | `M2AIGHxCGh2uOpTPgG0ma_mzWZ3-Q2U3HPNANdBIV1A` |
| Video | `R-KTPJ0FQJeFa4CMpz1hVY5oXNtsIxbi2vvJ6OTC8bE` | `wluWYPb5w-ghl-kvuPxH-z6xn_WcBurt2uRAQmwYZ5Y` |
| Upload record | `Xz8Gf_Y_1figSRzVVdYDIZ7uZXrCflEFFg6nUas4MRI` | `DBlAf0ehMeL4CdIm2JvTvsLnTg4QXTGne7dj8MP7fxk` |
| Comment | `WITqlpgiBnjzYVaJ8QJFal5iPIkJbm-OAMoKoq8Up6k` | `10tEprn8u-gXosnI4oxwv-4i4Vf1hfJNq55cBRWqkFg` |
| Reaction | `w0ZsS1ZNIFGmtPZxmfozArcvDYQOvurTo6SD17S2mgA` | `ywvz9L3cG1OGYq_zbM7qJKElE51_yP9A-qEgPxYHG0w` |
| Follow | `YLfQyRslTLeGZr2nT-Gmg-Otq-WyqkIWH0uPyUuLwlY` | `HJUIULlIbUEFzSENuVnd7WPl-GIQeHgXL1iqppclXXc` |

The wallet suite verified 28 messages per host with fresh keys. It also
compared all 21 browser items per host byte for byte, verified their RSA
signatures independently and checked the hashes of their public keys.
The text-only web wallet signed the descriptor. Its video key was unique and
different from the account. All eight upload projections passed. A separate
named-page playback check advanced the playhead for all four WebMs.

| Named signer | Video ID | Verified video address |
| --- | --- | --- |
| gateway | `k__otg7RiKdRwmA8MHSlNYb2eyrEHC3TgUMGi634QLM` | `q80KyOCxJeJEvCNolP3CK_wyuX7E9lRw4UZPG8nqwaw` |
| wander | `W12j2MbUOuYj7PjsrYgREpe_qJFAfrX2YI9r4XX6KHU` | `wsBmWqlr6sOK9X3U-1MF3-seBWBrybQxCcp3QuJKsHA` |
| permaweb | `FtOnWaO-y2Id761dvQ2BPirGSey_fJseGIpO0ws99ds` | `gy5r11EHZGXAJkVdr13bwTYwhSuXMxTOeQECECeYzAM` |
| web | `Lmceh_NQEzKwvTyRNFijNC_IC8XiStnsXgsvDfx1H78` | `3jthpKgBiAYHDbQyCuBgkvfUrYFswYai0Z42X-tHevA` |

For the restart check on 19542, two fresh Chromium sessions remained open
while the launcher node stopped and a new process loaded the same key,
stores and manifest. Both profiles reloaded, saved a second title and
reloaded again. All 16 writes still verified by ID and original signer,
including the encrypted snapshots and references.

| Host | Original address | Profile revision after restart |
| --- | --- | --- |
| localhost | `Wj4XvBHjStrqo62ChLvUuwEnm3AlaBuRDv2BjLJp4i8` | `t8lOvGjwAKPIvDM_PhB95bzvdmyXVt0srutjnxuiGV0` |
| writes.localhost | `I39FOekLqaVGfzT-aYzbNFeTd-SGIPVtt9wwdPxGQ8k` | `Vem9GeiG1jCz64nM6AF4ZRyOjqUHKoPBoOipl9mgj_0` |

The launcher run scored 9/12 on both origins. Homepage, signup, profile,
upload, native playback, comment and reaction, follow, legacy playback
and sign-out passed. Load contacted legacy hosts, the new title did not
appear in search in 30 seconds, and the view count did not appear after
32 seconds of playback. The read-only proxy refused the worker's index
writes with HTTP 405. This run cannot measure writable-index latency.

All five Gateway suites passed (comments, subscriptions, reactions,
preferences and playlists), as did the eleven frontend unit commands,
the manifest build, TypeScript and 18 static manifest tests. The frontend
check reported six warnings and zero errors. Stand-ins exercised the
wallet APIs. No public dispatch, settlement or real wallet was tested.

## Default stores on the merged candidate

The merge of `33829b4` with `d5e2db9` left `store`, `match-index`
and `store-all-signed` unset. Both record and video items used the same
credential-free `POST /~bundler@1.0/item` with `Content-Type: application/ans104`.
Require the receipt's `id` to match the local signature hash. The bundler
stores **and queues** the item, including a full video until the uploader
splits it into pieces. The current [forwarding decision](#where-a-write-goes)
supersedes that experiment.

### Why this works

On the first stock node with default stores and `store-all-signed=true`,
the old `POST /~cache@1.0/read/id?read=<ID>&committers=all` for a signed
95,888-byte WebM returned 500 with `{"ao-result":"body"}`. The ID
`7taCCnwJGTxT0-16lYl485bv44UCZFLLJlfMOdtSdR8` existed in
`cache-mainnet/http`. An exact GET through the cache returned 500.
The bundler route returned 200 and a matching ID for a channel, a separately
signed copy of the video and a 2 MiB binary. Exact reads returned the
original signed bytes and verified. Drop the duplicate ingress write.

On a fresh node with the final config, `/~meta@1.0/info/store` reported
`hb_store_lmdb` at `cache-mainnet/lmdb`, `hb_store_fs` at `cache-mainnet/fs`
and `hb_store_arweave` at `cache-mainnet/arweave`. The match index was
the same LMDB plus `hb_store_arlmdb` at `published-match-index`.
`store-all-signed` was false. No HTTP directory was created. The launcher
runs rebar from `_build/candidate/<port>`, sharing source and compiled
dependencies via links. This isolates the kernel's relative paths including
private and attested stores. This historical run predates the [store-backed search cutover](search-scale.md).

`scripts/candidate.sh start . 19540` held dispatch with 100000000 items,
1000000000000000 bytes and 4000000000 ms for both timers. Only for these tests
the node used a read-only Meilisearch proxy on 19559 and loopback 503 targets
on 19558 for the outbound bundler and Arweave routes. The sink saw no calls.
The plain manifest and `writes.localhost` served the same index. The kernel
was clean at `acb90b1419a427543cd46a1f4c05dd45a20b6801`.

### Chromium and restart

Each account wrote seven items. The channel, upload record, comment,
reaction, follow and profile edit verified under the account address.
The 95,888-byte video also verified under that address except for the
text-only web wallet, where a one-time key signed the file and the wallet
signed its ID in the upload record. The browser-wallet tests compared all
42 ANS-104 reads byte for byte with the POST and verified RSA signatures.
After restarting the same stores, all 56 items and two independently signed
2,097,152-byte payloads verified again by ID. The extra payloads test size
and storage only. No segmented player or playlist was involved.

| Host | Signer | Video or piece ID | Byte signer address |
| --- | --- | --- | --- |
| plain | Gateway Wallet | `eFaK2jhhdiR2DteE4ML22ifzyyXmKuaWVvu414o4Suk` | `g6Yu8h3EfM9QJrVtTQ90Qz7ULv1AXshCksWX7cxyOOo` |
| plain | Wander | `9GZOfjsTFXiKg1_5aBkd2I-eHC-kp5fzBlarYSKiU4c` | `HVp5vQ4HuBCkckyKTI4t8yb-8fMwvnICi4RQOUDk9DU` |
| plain | PermawebOS | `3-aLJ2P5mjvR9ksXmmOyxq3n67KK3pcKUEziWaqp2Ho` | `tfT1MWNdDAzyo742xWmc4tKPondZTJU52h7ve0SOakU` |
| plain | Web wallet | `1koU2uK7Be0oiZBQdlC5znDMLncTllsUF7mad8Knw54` | `d6Ur_BhDVY-855r8e-y-3vzJvVpH8DLlJ20FlpUhrJU` |
| plain | 2 MiB probe | `gLXnouV9rkYNHgXnUGoX5UYGnQbIGJBhXQ4CDN7b3WU` | `hphH7MjgNUZjWFsiG3yRExhDhHc958zNDlWdL9WFYPw` |
| named | Gateway Wallet | `E26Lhpjy7pxhRqFlSW3DTeGJ9PG_JjKNPDIHkenrpPY` | `uDUU9GdJVhR5dTH-8OUV25kZUVVyI1SHjzZPIVdxn7w` |
| named | Wander | `O4HuOTTIOxGOdOGJq0h2g6xk18bFBQ82iMSieXNR17Y` | `2tC4RBcRKKAU1nuX9oqE_Dz4yHGlwy9_LP0hWotTdq4` |
| named | PermawebOS | `dmYD4zp3ELkVekClUUKmc1E__HYhRDhXZol4Mq23Hj8` | `C1Iz6FxHXJ-4Mx5x5wSuf6iHrGBaYpFPEUOZC8gERuc` |
| named | Web wallet | `cjlBQPIM7TN6mtHeD-A4_VdeND9jqfKf9Nk05KvG7Uw` | `209RvcM2Ul8RxGWVkB1rLnAD34W3m2ZhBRKnRlppbRo` |
| named | 2 MiB probe | `7OQHHiFk7PNVGHxCLo6Bv_10xiYQExAGm7W5yhetzuw` | `hphH7MjgNUZjWFsiG3yRExhDhHc958zNDlWdL9WFYPw` |

Two separate Chromium sessions stayed open across the restart. Each
reloaded the edited profile and avatar, saved a second edit, then reloaded
again. The post-restart revisions verified with the original cookie owners.

| Host | Revision ID | Gateway address |
| --- | --- | --- |
| plain | `-CjWSfw7MHQgytJSNWMsablbgPQpi_4oIxnfuToOTOc` | `mkhqs2hdr-KUEgGtbpsrwbwHc8Y1Mi53zn48_2FVmBo` |
| named | `C2kH2wcU718EcHxh7mCacEtuizwQuzIaL1WhlRs1fxs` | `pqXt87EvZtSNCWF0DaL_gMyMM8jKSin9MLJ75Bp2-j8` |

Both twelve-step runs passed 9/12 and verified all seven writes. Steps
03–08, 10–12 passed, including legacy playback and a displayed view increase
from 0 to 1 after reload. Step 01 contacted `odysee.com`. Step 02 timed out
waiting for a video grid. Its cold Lua requests had no completed response
in the captured load step. Step 09 timed out on keyword and upload title.
The proxy refused index writes with 405. A legacy exact read for
`jWWe4Y2ZvosFsL37UvTPa_JFmbabtclDv0e-6PKi71s` returned the transaction
and output without a commitment under that ID. Its committer lookup
returned 404.

Keep the candidate's single exact lookup. The old attempt to reassemble
an LBRY commitment after deriving the outpoint ID is gone. Legacy keys
go through `~odysee-store@1.0`. Exact 43-character IDs, linked fields,
native verification and media use `~cache@1.0/read`. Native playback
selects `body` for Gateway and `data` for ANS-104.

Both hosts passed all five cookie suites. TypeScript, the eleven unit
commands, 21 static manifest tests and 11 homepage tests passed. Frontend
checks reported six warnings and zero errors. The first static manifest
run used the test's default loopback port 19283. The repeat used
`BUNDLER_TEST_PORT=19557`. No public publication or real wallet was tested.
