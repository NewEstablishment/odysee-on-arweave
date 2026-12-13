# Native wallet validation

For the merged page on plain and named hosts, see
[stock writes](../decisions/stock-writes.md#default-stores-on-the-merged-candidate).
The original comparison below used unmodified v0.11.1 without product devices.
See [wire probes and decision](../decisions/wallet-signers.md) and
[the source inventory](wallet-inventory.md).

## Original wallet branch evidence

| Check | Base 9fe4b3d | Candidate |
| --- | --- | --- |
| `pnpm run check` | 0 errors, 6 warnings | 0 errors, 6 warnings |
| `pnpm run typecheck:tsc` | Pass | Pass |
| `pnpm run test:static-manifest` | Routing, boundary and 15 tests passed | Same |
| `pnpm run build:manifest` | Node-address guard passed, 568 files | Guard passed, 569 files |
| HTTP(S) and WS(S) hosts in compiled JS | 89 distinct | Same set, zero additions |
| Gateway signup on stock | HTTP 404, no reply ID | Pass, one hosted signer |
| Gateway comment, video, descriptor | All three direct Chromium POSTs returned 404 | Pass, one committer |
| Browser ownership | No native wallet option | Three stand-ins passed |

The base failed at signup. Its three write requests were replayed from
Chromium with the original route, separately from signup. The candidate
preserves the default Gateway choice, hosted key and cookie model. Wire
compatibility with an application reply hook was outside the stock-node run.
The JavaScript scan also found no test origins, stand-in entry points or
arweave.app host in the candidate.

The production build rendered signup and login. Between those screens,
Playwright ran the real frontend services in Chromium in a fresh document
on the same origin, using Vite for module loading. It restored the exact
profile, published an 80,782-byte WebM with a 2,860-character description,
posted a Unicode comment, liked the upload, followed a channel, saved a
4,600-character bio, signed out and logged back in. The test waited for
profile verification on reload. It did not click through every editor.
The injected stand-ins rejected a prompt, returned a valid signature on
altered text and switched addresses. None of these attempts sent a write.

For each of the four accounts, a read-only observer in the running VM used
`hb_cache:read/2`, `hb_message:signers/2` and `hb_message:verify/3` with
`commitment-ids` equal to the exact ID. All 28 messages had one expected
signer and verified. The seven per account were the profile, video,
descriptor, comment, reaction, subscription and profile revision. For
browser writes the test recomputed the ID from the outgoing signature
independently, checked for absent cookies and compared every ANS-104
readback byte-for-byte with the POST. The stock bundler returned an
acknowledgement for each non-video item. The search worker projected all
four uploads with the right channel, data ID, title, description, two tags
and language, without writing to a search service.

| Wallet | Decoded committer | Comment ID | Upload ID |
| --- | --- | --- | --- |
| Gateway | `TNaQq57QkGLDWMVe3S0aDxZkrVSz7-MBlnuEnVQN_Fo` | `BJG7OVE4m73Nv7MhObgWiP0XsCuofgojK7Od_4zs90c` | `mz4QY8FXucvaJNdre-VmWNGUmXGByiQOQljHg2vX_Yo` |
| Wander | `ebp7r4gKNt6IDl-A4_o5HbEQW7LI7tU_7szD9hQXfAk` | `X1_1dmOw6bvXpwkl6-qHHXWWyrIRHo7yxGE7J3IR75k` | `odVRk6mUxaw6DG_bM2Zmy8yBLnk51IejQHhNcCUYcFQ` |
| PermawebOS | `BpMtxd8tx6wpKlV_ZK8px8yqr3e1EFI6CDgJHB5CMMM` | `YZYUeexu_GCIlFvDchZulPemH3rHcqmDTvDonrwPfsg` | `8Qxjg7bsL0jYpY50sUGfwBoTFeEOru3H5mCv7eSHUWY` |
| Arweave App | `L93aMv0YohX-CyGiujsxgFgYXiIXY33fYkOMiH0x4VE` | `c4ZcnTdyg1a7e_p8OIu3owfqODh6Ay3ncx7ywx-hVGc` | `caufLIFAv_dmCJWEIN8h-5Nu5F3FDyCTOuTt9SLO1ZE` |

Each pair above was independently read from the stock node, with its ID
present in `commitments`, its signature hash equal to the ID, its signer
equal to the selected account and its exact verify response true. Both
IDs appeared in exact query results. Only the web connector's local video
used a separate disposable signer, `qYVZQDZqRYBZT3kF7GAbQ6Iqvpa2NzUdK-NxzPuB6Ww`.
The descriptor commits to those bytes by their exact ID.

### Selected fields from the Wander readbacks

These are local test IDs. They were never published. A fresh run generates
different keys, signatures, timestamps and IDs.

```json
{
  "schema": "odysee-upload@1.0",
  "type": "video",
  "title": "Wallet video",
  "name": "wander1797124881979",
  "data-id": "UQhqQv0cDVr0KW42emiYxdxaPuJ69LXf3GmrpV1AZHE",
  "channel-id": "WGvkMNhqv9IwY7cceE9aOFeTFY622CdExZqBK5YsRSU",
  "media-type": "video/webm",
  "source-size": "80782",
  "timestamp": "1797124882",
  "commitments": {
    "odVRk6mUxaw6DG_bM2Zmy8yBLnk51IejQHhNcCUYcFQ": {
      "committer": "uri-did-ar-ebp7r4gknt6idl-a4-o5hbeqw7li7tu-7szd9hqxfak05lw5svrk",
      "commitment-device": "ans104@1.0"
    }
  }
}
```

```json
{
  "schema": "odysee-comment@1.0",
  "type": "comment",
  "profile-id": "WGvkMNhqv9IwY7cceE9aOFeTFY622CdExZqBK5YsRSU",
  "target": "odVRk6mUxaw6DG_bM2Zmy8yBLnk51IejQHhNcCUYcFQ",
  "body": "Wallet comment ✨",
  "timestamp": "1797124883",
  "commitments": {
    "X1_1dmOw6bvXpwkl6-qHHXWWyrIRHo7yxGE7J3IR75k": {
      "committer": "uri-did-ar-ebp7r4gknt6idl-a4-o5hbeqw7li7tu-7szd9hqxfak05lw5svrk",
      "commitment-device": "ans104@1.0"
    }
  }
}
```

The upload's original tags included `Type=video` and `Title=Wallet video`.
JSON field names were normalized to lowercase. Exact bytes preserved case.

### How to repeat

1. Start an isolated stock node with a fresh store and test identities.
   Configure the stock cookie and match hooks in the decision note.
   Keep the default stores and match index. Point both
   `bundler-ans104` and every Arweave route at a loopback HTTP 503 listener.
   Use an empty queue with `bundler-max-items=100000000`,
   `bundler-max-size=1000000000000000`, and both `bundler-max-idle-time`
   and `bundler-max-bundle-dispatch-delay` set to 4000000000 ms.
   Stop and discard the test node and queue afterward.
2. Build the manifest and serve `web/dist/public` on the same origin as
   that node. Preserve double slashes on proxying. This run used 19300 for
   initial stock probes, 19301 for the private runtime, 19302 for static
   files and API forwarding, 19303 for Vite and 19319 for the local sink.
   Playwright intercepted a simulated HTTPS wallet origin on 19304 without
   opening a listener. The sink received zero requests. No Meilisearch
   connection was needed. For homepage materialization only, the scratch
   server answered the search selector by querying a locally signed fixture
   with a thumbnail. The signup, signing, read, query, verification and
   bundler routes went to the real node.
3. From `odysee-frontend/` run `HYPERBEAM_STATIC_MANIFEST=true pnpm exec vite --base /public/ --host 127.0.0.1 --port 19303 --strictPort`.
   In a second shell, set the following test inputs. The WebM should be a
   small disposable clip. The single-process option was needed for the
   sandboxed Chromium launch on this machine.

```sh
HYPERBEAM_MANIFEST_URL=http://127.0.0.1:19302 \
WALLET_VITE_URL=http://127.0.0.1:19303 \
WALLET_TEST_WEBM=/path/to/test.webm WALLET_SINGLE_PROCESS=1 \
pnpm run test:native-wallet-signers
```

Pass the full manifest URL, including its trailing slash, or a local
name URL serving the manifest at its root. The test runner and Chromium
must both resolve that name to loopback. The intercepted wallet uses
port 19544. For each ID use `GET /~cache@1.0/read?read=<id>` with JSON
and `accept-bundle: true`, `GET /~cache@1.0/read/verify?read=<id>&ids=<id>`,
and `GET /~cache@1.0/read?read=<id>/commitments/<id>/committer`. Decode the DID with
`committerAddress`. Request `Accept: application/ans104` for original bytes.
For discovery, POST JSON to `/~query@1.0/only` with `return: paths`.
Use the comment's schema and target or the upload's schema and name,
listing those exact selector keys in `only`.

### Five steps with real Wander

1. Use a fresh browser profile with Wander and a disposable account. Open
   the candidate on a private node configured as above. Record the public
   address displayed by Wander and open the browser Network panel.
2. Choose **Wander extension** on signup. Enter a unique handle and approve
   address access and transaction signing. Approve the profile data item.
   Reload and confirm the same profile returns.
3. Publish a short WebM and approve the video and descriptor. For H.264
   MP4 with AAC-LC, approve the HLS playlist and descriptor. Check that
   the pieces require no prompts. Post a comment, like, follow and edit
   the profile.
4. Confirm ANS-104 requests omit credentials. Wallet-signed metadata goes
   to the held `/~bundler@1.0/item` route. WebM, HLS pieces and disposable
   thumbnails must use the [local codec](../decisions/hls-video.md#where-the-signed-items-go).
   Compare the signature hashes, receipts,
   exact reads, owners, query paths and verification responses. The
   playlist and descriptor should have the wallet's address. The init
   and media pieces should share a disposable address on a fresh upload.
5. Decline a comment and switch wallets. Confirm neither attempt posts as
   Gateway or the previous account. Switch back, sign out, choose Wander at
   login and confirm the original profile returns.

## Limits of the original wallet branch run

- Real extensions and real web-wallet popups were not exercised. The actual
  web connector used an iframe with a local RPC peer, the package verifier
  and a fresh signing key. The optional popup was unreliable in single-process
  Chromium and was blocked for that test origin. PermawebOS requires a
  provider exposing `signDataItem`. The web connector cannot sign binary
  image attachments. Large-video memory use was not benchmarked.
- No public dispatch, settlement, restart recovery or Meilisearch indexing
  was tested. Gateway HTTPSig messages stay local. Browser-signed comments
  and upload descriptions are capped at 3,072 UTF-8 bytes on this reader.
  The UI profile flow verified the long bio through the current profile.
- Session, profile, comment revision and control, upload revision, message
  verification, reaction, playlist, subscription, preference, notification
  and homepage tests passed. The three Gateway social lifecycle scripts
  passed with the stock commitment transport. Existing cookie playlist and
  preference scripts still returned 404 on their old ID route. Retrying
  in scratch with the stock Gateway transport reached a 400 on playlist
  reference set and an unavailable `odysee-preference@1.0` device. Hosted
  settings sync can report a failure on a stock node. No private setting
  or private playlist support is claimed for browser wallets.
- No backend or upstream changes. Backend suites, the upload reindex smoke
  and the notification browser smoke were outside this isolated run.
