# Signed writes on HyperBEAM v0.11.1

Use one stock commit per write. A separate signup request asks for a
client-held Gateway Wallet. The browser can recover the same profile after a
node restart without putting its private key in the operator's store.

## Request and response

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
