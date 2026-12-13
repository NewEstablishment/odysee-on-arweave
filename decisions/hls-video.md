# Native video as an HLS media playlist

## Playback experiment before implementation

I used a six-second 640×360 H.264/AAC MP4 with one-second keyframes and
ffmpeg -c copy, HLS VOD, one-second segments. I tried both a v7 fMP4
playlist with EXT-X-MAP and a v3 MPEG-TS playlist. Each file was served
whole with its media type. I tested extensionless IDs as well as .m3u8.

| Opened in | fMP4 | MPEG-TS |
| --- | --- | --- |
| Chromium 145.0.7632.6, candidate page, stock node, hls.js attached | 640px, 2.21s | 640px, 2.21s |
| Same Chromium, navigate to ID with playlist MIME type | Media document, 1.35s | Media document, 1.36s |
| Same Chromium, navigate to .m3u8 | Media document, 1.37s | Media document, 1.37s |
| Same Chromium, native video element with ID | 1.37s | 1.36s |
| Playwright WebKit 26.0, direct URL | Launch aborted | Launch aborted |
| Playwright Firefox 146.0.1, page | Launch aborted | Launch aborted |

Times are samples of advancing playback after requesting play. I stored
the fixtures with the page's write route and used a .m3u8 URL fragment to
select the unmodified player's HLS branch. The direct tests used a local
HTTP server. Native Chromium requested bytes=0- even with whole 200s.
The page did too before hls.js attached, because React set video.src.
WebKit and Firefox aborted twice in macOS _RegisterApplication before
navigation. No result for Safari, Firefox or branded Chrome follows from
the Chromium result.

## Choice

Use a single VOD rendition. The player already uses hls.js. Use
[MP4Box.js](https://github.com/gpac/mp4box.js) 2.6.0 on demand in the
uploader. Its maintained TypeScript build has a BSD-3-Clause licence, no
runtime dependencies, a combined initialization segment and sample-table
access for exact random access cuts. fMP4 keeps the encoded MP4 samples,
avoids a transport stream muxer and avoids transcoding. An arbitrary byte
slice cannot supply timestamps, decoder state or random access.

Write each whole piece through the selected wallet signer. Write the M3U8
last among the media items. Keep the separate signed upload record for
channel ownership, revisions and discovery. Bind the playlist digest to
that record and each piece's SHA-256 to a comment in the playlist.
A normal HLS client ignores the comments. The page must check the bytes
before handing them to hls.js. A browser-controlled direct media load
cannot enforce this or promise to omit Range.

Use origin-relative /<ID> references. Direct requests for two existing
public IDs on arweave.net returned 302 to different sandbox hosts, each
retaining /<ID>. Requesting the second ID on the first sandbox host
redirected to the second sandbox host. Resolution still depends on the
gateway serving the items and permitting redirects and cross-origin reads.
No upload or public gateway playback was attempted. The page can translate
IDs to the configured node's generic cache reads, including on a name host
where the manifest owns the root.

## Signing boundary

Keep one [wallet signer](wallet-signers.md) for a publish attempt. A
browser wallet signs two ANS-104 items, the playlist and the upload
record. The playlist data is the exact UTF-8 M3U8. Only the
[ANS-110 fields](https://raw.githubusercontent.com/ArweaveTeam/arweave-standards/master/ans/ANS-110.md)
and Content-Type are tags. No ao-data-key is needed. The 3,072-byte
limit on renamed fields does not apply to this body.

Reuse the text-only connector's local signer for the init and all media
pieces. Lazily generate one nonextractable RSA-PSS key for the upload
and never persist it. A regenerated thumbnail can be signed separately
by the picker with another disposable key. Only the wallet can authorize
the playlist and record that bind these IDs. Prompting on every fragment
would provide no extra binding of the bytes. After reload a fresh key can
sign any missing pieces.

### Where the signed items go

A piece signed by a one-time key must never be sent to a public bundler.
A free allowance belongs to each signer. Generating a new key for each
upload would draw a fresh allowance every time. Keep all video bytes on
the serving node until the owner chooses their destination. Holding a
queue during tests is insufficient because a live node can dispatch it.

Keep both posting decisions in `walletSigner.ts`. `postVideoPiece` handles
init, media and original single-file videos. `postMetadata` handles the
playlist, record, thumbnail and other signed application messages.
A disposable thumbnail must also stay local. Only wallet-signed metadata
can enter the browser's bundler route. Changing metadata publication must
not change the video route.

Gateway Wallet uses the existing [explicit subject commit](stock-writes.md).
This costs no prompts or key export. The node signs the JSON or multipart
payload with HTTPSig. Include the retry fields under payload alongside
the multipart file. The final ID stage avoids echoing binary data.

For browser video, submit the exact signed ANS-104 item as an opaque
octet stream to the stock codec on the serving node. Request storage of
the decoded result and resolve its signed ID in the same sequence.

```text
POST /~ans104@1.0/deserialize&cache-control=no-cache,store/id&committers=all
```

On stock v0.11.1 the codec returned the local signature hash in `body`,
indexed both retry fields and reproduced the entire signed WebM item on
an exact read. Reject a mismatched receipt. The earlier `//id` probe
depended on an inbound HTTP store absent from the default read stack.
The [bundler probe](stock-writes.md#default-stores-on-the-merged-candidate)
stored and queued the video. Only wallet-signed metadata still uses that
route. Check its `id` against the same signature hash calculation.

## Format and recovery

Fragment video/mp4 with a single avc1 track, optionally one mp4a.40.2
(AAC-LC) track. Preserve the original file as one item for other inputs,
including WebM, MOV, HEVC, AV1, fragmented MP4, extra tracks, changing
sample descriptions and non-sync starts. Make this choice before writing
the first piece. A failed write interrupts the upload. It must never
silently restart as a single file. Playback of an original file depends
on the browser's decoder. The HLS checks require Web Crypto.

Read the movie index, then one fragment at a time. Cut immediately before
the first random access point after at least 2 MiB of combined sample data
or six seconds of video, whichever comes first. A long GOP can exceed
both limits. Group audio by decode time and flush the tail at EOF. Keep
both tracks in the same initialization item and one moof/mdat pair per
track per segment. The byte count excludes container overhead. The upload
record keeps the source size and media type for the existing projection.
Download verifies and concatenates the initialization item and media in
playlist order. The file has the same encoded streams in a new fMP4
container. This needs memory for the whole file. Existing single-file
records still point to their original object. The native browser may
request ranges on that path and seeking on stock nodes is not guaranteed.

For a retry, query by channel-id and hls-key (SHA-256 of the piece).
Verify the named commitment, media type and actual bytes before reusing
a piece or thumbnail. A profile selector alone gives no authority. Check
the playlist separately by title and type, exact committer, text and
metadata, avoiding private retry tags on the public playlist. Reselecting
the file redoes local packaging. No file, key or journal survives reload.
Discovery requires a current match index. Concurrent uploads can race
and independent upload records are not deduplicated.

The playlist carries Type=video, Title (150 characters), Description (300)
and one Topic field per tag. The message parser treats spaces, plus signs
and dots in keys specially. Percent-escape topic suffixes and keep the
original topic as the tag value. This keeps the signed tags readable
through the node even for names such as `Topic:my%20topic`.
The record retains the full editable metadata. Changing a title later
does not rewrite the playlist.

## Reader and local evidence

The verified record points to /<ID>#sha256=<base64url>. Verify the whole
playlist against that pin and the whole initialization and media items
against #SHA256 comments. This also works when the binary response carries
no signature headers. Trust in record verification remains with the
configured node, as for other native messages. On video.localhost a bare
ID returned the application HTML with status 200. The cache read returned
the exact playlist. Resolve native records, named verifications, committers
and media through ~cache@1.0/read on the configured origin.

Use hls.js on MediaSource and ManagedMediaSource. Omit the initial video
src and remote playback so no second loader races the checks. On other
engines verify every piece before giving the native element a local fMP4
blob. This costs full-file memory and startup time. Direct navigation is
outside these guarantees.

In the initial stock v0.11.1 test the 32 s and 7 s Chromium uploads
produced 11 and 7 media pieces. ffprobe found a keyframe first in every piece. The player
crossed five boundaries on each and sought to the middle and near the
end. Delayed reads also exercised seeks outside the buffer. A one-byte
change in piece two stopped playback and displayed Retry. After six
successful MP4 writes a reload and retry wrote only the other six MP4
items, playlist and record. Dropping the signed playlist response in a
second test left only the record to post, including when the picker
regenerated the same JPEG. The same video played on a name host and
from a separate page origin. Removing MediaSource in Chromium exercised
the full-file path. The lazy production chunk including MP4Box and the
uploader was 207,311 bytes (47.85 kB gzip in the build report).

On the merged stock candidate, the 7 s input yielded one init and seven
media items. Gateway used its hosted signer throughout. Wander, PermawebOS
and the web connector with local test wallets each made two signing
calls. The 168 s input yielded 28 segments and a 3,451-byte playlist.
The downloaded file equalled the concatenated player responses. Both
Gateway and Wander passed interrupted upload, lost playlist reply and
one-byte media corruption tests. A changed piece on Download yielded a
visible error and no file. WebM, MOV, AV1 and fragmented MP4 played from
their original items. HEVC round-tripped intact, but this Chromium showed
zero video frames even when playing the input locally.

With the stock subject commit and default stores, Gateway and Wander
again passed MP4 playback, both seeks, Download, WebM, interrupted upload,
lost playlist reply and tamper checks. For a fresh Wander upload the
codec received one thumbnail, one init and seven segments. Only the
playlist and record reached the node's held bundler. The seven-second
download matched all 18,814,114 bytes of the concatenated pieces.

Run `node tests/e2e/candidate.mjs <local-manifest-URL> --video` from the
frontend for signup and steps 5 and 6. The check compares ffmpeg streamhash
with codec copy on the input and on the concatenated player responses.
This compares compressed audio and video packet bytes independently of
MP4 layout. The test also checks the signed IDs, digest chain, whole
responses and absence of network Range requests.
