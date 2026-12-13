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

## Format and recovery

Accept video/mp4 with a single avc1 track, optionally one mp4a.40.2
(AAC-LC) track. Refuse fragmented sources, extra tracks, changing sample
descriptions, non-sync starts and unsupported containers/codecs including
WebM, MOV, HEVC and AV1. Non-video uploads retain their existing write.
The player needs Web Crypto, so use a secure origin or localhost.

Read the movie index, then one fragment at a time. Cut immediately before
the first random access point after at least 2 MiB of combined sample data
or six seconds of video, whichever comes first. A long GOP can exceed
both limits. Group audio by decode time and flush the tail at EOF. Keep
both tracks in the same initialization item and one moof/mdat pair per
track per segment. The byte count excludes container overhead. The upload
record keeps the source size and media type for the existing projection.
The original MP4 bytes are gone, so hide Download. Old single-file records
still point to their old object. There is no conversion or guarantee of
seeking on stock nodes.

Use a profile ID and hls-key as exact query selectors. The key is SHA-256
of the piece, or a hash of the playlist digest and tags for the final item.
Reselecting a file after interruption repeats the local packaging, verifies
the named commitment and profile owner, and compares the returned bytes
before reusing any ID. Apply the same rule to a regenerated video thumbnail.
There is no local journal or retained file. Discovery
requires a current match index. This does not make two concurrent publishers
atomic or deduplicate independent upload records.

The playlist carries Type=video, Title (150 characters), Description (300)
and one Topic field per tag. The message parser treats spaces, plus signs
and dots in keys specially. Percent-escape topic suffixes and keep the
original value so an ANS-104 writer can reconstruct the canonical tag.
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

On stock v0.11.1 the 32 s and 7 s Chromium uploads produced 11 and 7
media pieces. ffprobe found a keyframe first in every piece. The player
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

Run `node tests/e2e/candidate.mjs <local-manifest-URL> --video` from the
frontend for signup and steps 5 and 6. The check compares ffmpeg streamhash
with codec copy on the input and on the concatenated player responses.
This compares compressed audio and video packet bytes independently of
MP4 layout. The test also checks the signed IDs, digest chain, whole
responses and absence of network Range requests.
