# Verify legacy playback in the browser

A stock v0.11.1 node serves whole objects. A manifest can also live on
a different origin from that node. Keep the video element's single-range
interface inside the browser and give the data node only whole GETs.

## Previous path

The page hydrated an immutable claim (an outpoint read tried
`~cache@1.0/read?read=odysee/stream-id/<txid>:<nout>` first) or resolved
a name through the claim store. The Redux file action could use a URL
already on the claim. Otherwise it called the SDK-shaped get and tried
a second resolver using `odysee/stream/<uri>` or an external URL. The
viewer also fetched stream evidence into unused state. The direct player
skipped its HEAD probe for node media and requested byte ranges from
`~cache@1.0/read?read=odysee/media/stream-id/<txid>:<nout>`. The node
reassembled plaintext. Forwarding and serving ranges required two kernel
patches. Downloads put the same source on an anchor. The debug panel
could separately HEAD the reassembled media.

## Decision

Use one worker in the manifest. The static sw.js handles push notifications
and clears caches on activation. web/src/service-worker.ts initializes
Firebase for push. The SSR shell registers /sw.js, manifest builds disable
push registration and the Arweave publisher excludes sw.js. Leave those
non-manifest integrations alone. Build the playback worker at the manifest
root and register it with that directory as scope, including / on a name
host. Wait for control and explicitly request a claim after a hard reload.
Refuse legacy playback without worker control. Buffering a gigabyte before
first frame would make seeking impractical on memory-constrained devices.

The page supplies its runtime node origin and the selected immutable
outpoint. The worker reads the stream record by outpoint, verifies the
display-order double SHA-256 of its raw transaction, parses that exact
output's claim or update script, and reads Claim.stream.source.sd_hash
from the pushed protobuf. Reject disagreement with the record. The hash
names the exact descriptor bytes. Check SHA-384 before parsing them and
before decrypting each complete blob with AES-CBC. The last blob's padding
determines total length. Return only requested plaintext slices. A failed
check must stop the player and show an error.

Trust the installed app and the initial choice of outpoint. A name or
claim ID is a locator. This does not prove chain inclusion, currentness,
update ancestry or a channel signature. A data node can withhold bytes.
It cannot change what plays at that outpoint. A compromised app host can
replace the verifier itself.

Keep the three playback reads together. On this branch they use the cache
device. The store-device branch moves them to `~odysee-store@1.0/read`,
`descriptor?hash=…` and `blob?hash=…`. Use one contract per build.
Keep the native upload path independent.

## Integration and checks

`ui/util/lbryReads.ts` owns the node URLs. A direct outpoint page gets its
record both for UI hydration and for the worker's independent verification.
An immutable LBRY commitment ID is also checked against the SHA-256 of the
transaction ID bytes and big-endian output index. An address under the
manifest's `lbry/` path carries the outpoint and the runtime node origin.
The worker omits credentials and refuses redirects. It answers single
ranges locally and reuses one open descriptor and its checked tail across
seeks. A download waits for the whole verified response before handing a
Blob URL to the browser. This can use substantial memory for large files.

The worker replaces the old media URL only for historical claims. Native
uploads still use the existing immutable data source. Both share Redux
selection, the source hook and download action. Skip legacy hover players
and generated scrub sprites so they cannot race control of the page.

Use a stock node with an isolated store, a fresh local wallet, the read-only
`cache-mainnet/http` entry and the read-only search proxy. Run
`rebar3 device local` directly, omitting the candidate patch step and upload
indexer. For these runs a loopback source supplied public raw transactions,
descriptors and encrypted blobs from the local corpus to the normal stores.
The browser driver blocked all off-node requests before transport. A recording
proxy in front of the node preserved request headers and response CORS. The
cross-origin run set the page's existing node meta tag to the second origin.
Stock v0.11.1 returned `Access-Control-Allow-Origin: *` for these anonymous
GETs. The name-host run used a manifest subdomain of localhost.

Headless Chromium 145 on loopback, medians of three fresh contexts in ms.
Navigation ends at the first video frame callback. The player interval
starts at media loadstart. Seeks end at seeked and require time to advance
again. All playback reads for these cases returned whole 200 responses.
No Range header reached the node.

| Outpoint | Bytes | Navigation | Player | 10% | 50% | 90% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `0431edb6278dd3b839c772e2057027f4d69ad61b76f85ed420275f15d0ce4f22:0` | 2,594,461 | 1,984 | 152 | 44 | 88 | 128 |
| `3acaea994fe445ff61185c0ad3dad5ed579aa3bf38826a8ca31887bcb046363a:0` | 84,652,323 | 2,396 | 163 | 177 | 275 | 152 |

First visit, forced reload, second tab, name host and separate origin all
played. The small download matched the claim's plaintext SHA-384. A changed
record hash, flipped descriptor byte, flipped blob byte and unavailable
worker each produced an in-player error. Delaying a damaged third blob
until playback had started also stopped the player.

The isolated candidate step used the second outpoint above and passed
three times. The full run selected a Bitcoin result whose descriptor was
absent from the corpus. The worker refused its 404. A temporary build
changing only the three read URLs played and sought successfully against
the stock store-device branch at `0a0cfb0`.

The 972,203,130-byte HEVC stream advanced audio and sought, with zero video
frames in this Chromium shell. FFmpeg decoded four worker-returned keyframes
separately. Firefox and WebKit aborted in macOS application registration
before navigation. These runs provide no evidence of video rendering there.
