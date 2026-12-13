import type Hls from 'hls.js';
import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js';
import { fetchVerifiedNativeMessage, hyperbeamStoreReadPath } from 'util/hyperbeam';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { sha256 } from 'util/nativeHls';

function playlistItems(text: string) {
  const entries: [string, string][] = [];
  const pattern = /^#SHA256:([\w-]{43})\n(?:#EXT-X-MAP:URI="\/([\w-]{43})"|#EXTINF:[\d.]+,\n\/([\w-]{43}))$/gm;
  for (const [, hash, init, media] of text.matchAll(pattern)) {
    entries.push([init || media, hash]);
  }
  if (entries.length < 2) throw new Error('Invalid video playlist');
  return entries;
}

async function readItem(id: string, digest: string, signal?: AbortSignal, playlist = false) {
  let data: ArrayBuffer;
  if (playlist) {
    // A plain read can wrap the playlist and its signed tags in multipart.
    const item = await fetchVerifiedNativeMessage(id, signal);
    if (!item) throw new Error('Invalid signed video playlist');
    data = new Uint8Array(item.rawData).buffer;
  } else {
    const url = `${hyperbeamNodeBase()}/${hyperbeamStoreReadPath(id)}`;
    const response = await fetch(url, { signal, redirect: 'error' });
    if (response.status !== 200) throw new Error('Missing video item');
    data = await response.arrayBuffer();
  }
  if ((await sha256(data)) !== digest) throw new Error('Video item checksum mismatch');
  return data;
}

// The playlist and fragments share a loader. Never give hls.js a progress
// callback with partial data. Only IDs listed in the checked VOD can load.
export function verifiedHlsLoader(HlsClass: typeof Hls, source: string, digest: string, fail: () => void) {
  const playlistId = new URL(source).pathname.slice(1);
  let hashes = new Map<string, string>();
  return class extends HlsClass.DefaultConfig.loader {
    private controller = new AbortController();

    abort() {
      this.controller.abort();
      super.abort();
    }

    destroy() {
      this.controller.abort();
      super.destroy();
    }

    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      this.context = context;
      const { stats, controller } = this;
      const id = new URL(context.url).pathname.slice(1);
      const playlist = id === playlistId && context.responseType === 'text';
      const hash = playlist ? digest : hashes.get(id);
      if (!hash || context.rangeEnd) return fail();

      stats.loading.start = performance.now();
      const timeout = setTimeout(fail, config.timeout);
      readItem(id, hash, controller.signal, playlist)
        .then((bytes) => {
          if (controller.signal.aborted) return;
          stats.loading.first = stats.loading.end = performance.now();
          stats.loaded = stats.total = bytes.byteLength;
          const data = playlist ? new TextDecoder().decode(bytes) : bytes;
          if (typeof data === 'string') hashes = new Map(playlistItems(data));
          callbacks.onProgress?.(stats, context, data, null);
          callbacks.onSuccess({ data, url: context.url, code: 200 }, stats, context, null);
        })
        .catch(() => {
          if (!controller.signal.aborted) fail();
        })
        .finally(() => clearTimeout(timeout));
    }
  };
}

// Without MediaSource, native HLS owns its requests and cannot check hashes.
// Give the native element a local fMP4 only after checking every piece.
export async function verifiedVideoBlob(source: string, digest: string, signal?: AbortSignal) {
  const playlist = await readItem(new URL(source).pathname.slice(1), digest, signal, true);
  const parts: ArrayBuffer[] = [];
  for (const [id, hash] of playlistItems(new TextDecoder().decode(playlist))) {
    parts.push(await readItem(id, hash, signal));
  }
  return new Blob(parts, { type: 'video/mp4' });
}
