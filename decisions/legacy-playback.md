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
