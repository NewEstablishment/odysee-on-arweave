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

Store each whole piece through the existing cookie writer. The last media
write is the M3U8 itself. Keep the separate signed upload record for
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

The pinned auth hook calls secret@1.0, which signs using the node's default
commitment device. An exact read of a playlist's named commitment returned
httpsig@1.0. The existing writer does not expose per-write ANS-104 signing.
Keep that writer. Supply the [ANS-110 fields](https://raw.githubusercontent.com/ArweaveTeam/arweave-standards/master/ans/ANS-110.md)
as message fields. The signing integration must encode the body as item
data, preserve Content-Type, Title, Type, Description and Topic:<value>
tag spelling (HyperBEAM normalizes keys to lowercase), and return the
signed item's ID for each link. There is no browser wallet or second
signing path here.
