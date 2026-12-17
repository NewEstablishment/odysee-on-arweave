/// <reference lib="webworker" />
import { claimPathParts } from '../../ui/util/hyperbeam-route';
import { byteRange, openStream } from '../../ui/util/lbryStream';

declare const self: ServiceWorkerGlobalScope;

const prefix = new URL('lbry/', self.registration.scope).href;
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', (event) => {
  if (event.data === 'claim') event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.url.startsWith(prefix)) event.respondWith(serve(event));
});

// Reuse the descriptor and checked tail across seeks. Keep at most one
// open stream here. A new page, including a reload, starts a fresh check.
let current: { client: string; url: string; stream: ReturnType<typeof openStream>; failed: boolean };

async function serve({ request, clientId }: FetchEvent) {
  const url = new URL(request.url);
  // The path after `lbry/` is the claim's: `<TxID>/outputs/<nout>`.
  const locator = url.pathname.slice(new URL(prefix).pathname.length);
  const node = url.searchParams.get('node');
  if (!claimPathParts(locator) || !node || !/^https?:\/\//.test(node) || new URL(node).origin !== node) {
    return Response.error();
  }
  if (current?.client !== clientId || current.url !== request.url) {
    current = { client: clientId, url: request.url, stream: openStream(node, locator), failed: false };
  }
  const entry = current;
  async function fail() {
    entry.failed = true;
    const client = await self.clients.get(clientId);
    client?.postMessage({ type: 'lbry-error', url: request.url });
  }

  try {
    const stream = await entry.stream;
    if (entry.failed) throw new Error('Playback stopped');
    const range = request.headers.get('range');
    const bounds = byteRange(range, stream.size);
    if (!bounds) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${stream.size}` } });

    const { start, end } = bounds;
    const headers = new Headers({
      'content-type': /^(audio|video|image)\/[a-z0-9.+-]+$/i.test(stream.mediaType)
        ? stream.mediaType
        : 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-length': String(end - start),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    });
    if (range) headers.set('content-range', `bytes ${start}-${end - 1}/${stream.size}`);
    const init = { status: range ? 206 : 200, headers };
    if (request.method === 'HEAD') return new Response(null, init);

    let position = start;
    const stop = new AbortController();
    return new Response(
      new ReadableStream({
        async pull(controller) {
          try {
            const piece = await stream.slice(position, end, stop.signal);
            if (stop.signal.aborted) return;
            if (entry.failed) return controller.error();
            controller.enqueue(piece);
            position += piece.length;
            if (position === end) controller.close();
          } catch (error) {
            if (stop.signal.aborted) return;
            await fail();
            controller.error(error);
          }
        },
        cancel() {
          stop.abort();
        },
      }),
      init
    );
  } catch {
    await fail();
    return Response.error();
  }
}
