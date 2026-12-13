import { createFile, DataStream, MP4BoxBuffer, MultiBufferStream, type Sample } from 'mp4box';
import type { NativeUploadMetadata } from 'util/nativeUploadRevisions';
import { HLS_TYPE, sha256 } from 'util/nativeHls';

const TARGET_BYTES = 2 * 1024 * 1024;
export const UNSUPPORTED = 'Choose an unfragmented MP4 with H.264 video and optional AAC-LC audio.';

async function readMovie(file: Blob) {
  const mp4 = createFile();
  // Follow MP4Box's offsets to moov, skipping mdat even for a tail index.
  for (let offset = 0; !mp4.moov && offset < file.size; ) {
    const chunk = await file.slice(offset, offset + 1024 * 1024).arrayBuffer();
    const next = mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(chunk, offset));
    if (!(next > offset)) throw new Error(UNSUPPORTED);
    offset = next;
  }
  if (!mp4.moov || !mp4.ftyp) throw new Error(UNSUPPORTED);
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
    throw new Error(UNSUPPORTED);

  for (const track of tracks) {
    const samples = mp4.getTrackSamplesInfo(track.id);
    if (!samples[0]?.is_sync || samples.some((s) => s.description_index !== 0 || s.offset + s.size > file.size)) {
      throw new Error(UNSUPPORTED);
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
  const { mp4, video, audio, init } = await readMovie(file);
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
      if (!mp4.createFragment(track_id, from, to - 1, stream)) throw new Error(UNSUPPORTED);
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

export async function uploadHls(
  file: Blob,
  metadata: NativeUploadMetadata,
  store: (body: Blob, key: string, fields?: Record<string, string>) => Promise<string>
) {
  const lines: string[] = [];
  let longest = 0;
  for await (const { bytes, duration } of fragments(file)) {
    const hash = await sha256(bytes);
    const id = await store(new Blob([bytes], { type: 'video/mp4' }), hash);
    lines.push(`#SHA256:${hash}`);
    if (duration) {
      longest = Math.max(longest, duration);
      lines.push(`#EXTINF:${duration.toFixed(6)},`, `/${id}`);
    } else {
      lines.push(`#EXT-X-MAP:URI="/${id}"`);
    }
  }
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
  const tags = {
    Title: Array.from(metadata.title || '')
      .slice(0, 150)
      .join(''),
    Type: 'video',
    Description: Array.from(metadata.description || '')
      .slice(0, 300)
      .join(''),
    // Spaces and + introduce types, dots scope keys in the singleton parser.
    ...Object.fromEntries(
      (metadata.tags || []).map((topic) => [`Topic:${encodeURIComponent(topic).replaceAll('.', '%2E')}`, topic])
    ),
  };
  const blob = new Blob([playlist], { type: HLS_TYPE });
  const digest = await sha256(await blob.arrayBuffer());
  const key = await sha256(new TextEncoder().encode(JSON.stringify([digest, tags])).buffer);
  return { id: await store(blob, key, tags), digest };
}
