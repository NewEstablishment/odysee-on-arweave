import { createFile, DataStream, MP4BoxBuffer, MultiBufferStream, type Sample } from 'mp4box';
import { sha256 } from 'util/nativeHls';

const TARGET_BYTES = 2 * 1024 * 1024;
// Pieces the wallet signs in one request: a wallet signs at most 25.
const BATCH_BYTES = 16 * 1024 * 1024;
const BATCH_ITEMS = 25;

async function readMovie(file: Blob) {
  const mp4 = createFile();
  // Follow MP4Box's offsets to moov, skipping mdat even for a tail index.
  for (let offset = 0; !mp4.moov && offset < file.size; ) {
    const chunk = await file.slice(offset, offset + 1024 * 1024).arrayBuffer();
    const next = mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(chunk, offset));
    if (!(next > offset)) return;
    offset = next;
  }
  if (!mp4.moov || !mp4.ftyp) return;
  const { isFragmented, videoTracks, audioTracks, tracks } = mp4.getInfo();
  const [video] = videoTracks;
  const [audio] = audioTracks;
  if (
    isFragmented ||
    videoTracks.length !== 1 ||
    !video.codec.startsWith('avc1.') ||
    audioTracks.length > 1 ||
    (audio && audio.codec !== 'mp4a.40.2') ||
    tracks.length !== 1 + audioTracks.length
  )
    return;

  for (const track of tracks) {
    const samples = mp4.getTrackSamplesInfo(track.id);
    if (!samples[0]?.is_sync || samples.some((s) => s.description_index !== 0 || s.offset + s.size > file.size)) {
      return;
    }
    mp4.setSegmentOptions(track.id, null, {});
  }
  if (!mp4.ftyp.compatible_brands.includes('iso6')) mp4.ftyp.compatible_brands.push('iso6');
  return {
    mp4,
    video: mp4.getTrackSamplesInfo(video.id),
    audio: audio ? mp4.getTrackSamplesInfo(audio.id) : [],
    init: mp4.initializeSegmentation().buffer,
  };
}

async function* fragments(file: Blob) {
  const movie = await readMovie(file);
  if (!movie) return;
  const { mp4, video, audio, init } = movie;
  yield { bytes: init, duration: 0 };

  let firstVideo = 0;
  let firstAudio = 0;
  let audioEnd = 0;
  let size = 0;
  for (const [i, sample] of video.entries()) {
    size += sample.size;
    const next = video[i + 1];
    if (next && !next.is_sync) continue;
    const end = (sample.dts + sample.duration) / sample.timescale;
    const duration = end - video[firstVideo].dts / sample.timescale;
    const audioLimit = next ? end : Infinity;
    while (audioEnd < audio.length && audio[audioEnd].dts / audio[audioEnd].timescale < audioLimit) {
      size += audio[audioEnd++].size;
    }
    // Cut only between GOPs. Bound the seek interval on low bitrate video.
    if (next && size < TARGET_BYTES && duration < 6) continue;

    const stream = new DataStream();
    async function append(samples: Sample[], from: number, to: number) {
      if (from === to) return;
      const { offset, track_id } = samples[from];
      const last = samples[to - 1];
      const bytes = await file.slice(offset, last.offset + last.size).arrayBuffer();
      mp4.stream = new MultiBufferStream(MP4BoxBuffer.fromArrayBuffer(bytes, offset));
      if (!mp4.createFragment(track_id, from, to - 1, stream)) throw new Error('Could not create the MP4 fragment.');
      mp4.releaseUsedSamples(track_id, to);
    }
    await append(video, firstVideo, i + 1);
    await append(audio, firstAudio, audioEnd);
    yield { bytes: stream.buffer, duration };
    firstVideo = i + 1;
    firstAudio = audioEnd;
    size = 0;
  }
}

// Store the pieces, a batch at a time, and return the playlist text and its
// digest. The upload item is the playlist with the upload's metadata as tags
// (`nativeUploads.ts`).
export async function uploadHls(
  file: Blob,
  store: (pieces: Array<{ body: Blob; hash: string }>) => Promise<Array<string>>
) {
  const lines: string[] = [];
  let longest = 0;
  let batch: Array<{ body: Blob; hash: string; duration: number }> = [];
  async function flush() {
    const ids = await store(batch);
    batch.forEach(({ hash, duration }, index) => {
      lines.push(`#SHA256:${hash}`);
      if (duration) {
        longest = Math.max(longest, duration);
        lines.push(`#EXTINF:${duration.toFixed(6)},`, `/${ids[index]}`);
      } else {
        lines.push(`#EXT-X-MAP:URI="/${ids[index]}"`);
      }
    });
    batch = [];
  }
  for await (const { bytes, duration } of fragments(file)) {
    batch.push({ body: new Blob([bytes], { type: 'video/mp4' }), hash: await sha256(bytes), duration });
    const batchBytes = batch.reduce((size, { body }) => size + body.size, 0);
    if (batch.length >= BATCH_ITEMS || batchBytes >= BATCH_BYTES) await flush();
  }
  if (batch.length) await flush();
  if (!lines.length) return;
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXT-X-TARGETDURATION:${Math.ceil(longest)}`,
    '#EXT-X-INDEPENDENT-SEGMENTS',
    ...lines,
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
  return { playlist, digest: await sha256(new TextEncoder().encode(playlist).buffer) };
}
