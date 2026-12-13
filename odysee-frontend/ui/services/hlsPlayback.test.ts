import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { DataItem } from 'warp-arbundles';

const playlist = 'y2Yl_EGV5o7hlEzuXKmq2T1oKZpuypL-UZkfi2Pk4EE';
const digest = 'GkfjiNFokLmStSA_H9DUtN3_pzZqaJo_GwkiyhRNbDs';
const init = '4kTDrutyzm1A_bIcGLMGhPcHozGcvnAFtC0_mtItE6U';
const piece = 'VPj0W7xQBDFe_mgjOFZxY4XYhHFFFhdtlK8kj0kS7y0';
const source = 'http://127.0.0.1:19524/' + playlist;

function fixture(name: string) {
  return readFileSync(new URL('../../tests/fixtures/native/' + name, import.meta.url));
}

describe('signed video playlist', () => {
  const header = fixture(init + '.mp4');
  const video = new DataItem(fixture(piece + '.ans104')).rawData;
  let item: Buffer;
  let verifiedVideoBlob: typeof import('./hlsPlayback').verifiedVideoBlob;

  beforeEach(async () => {
    item = fixture(playlist + '.ans104');
    vi.stubGlobal('window', { location: new URL(source) });
    ({ verifiedVideoBlob } = await import('./hlsPlayback'));
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const id = new URL(url).searchParams.get('read');
      if (id === init) return new Response(header);
      if (id === piece) return new Response(new Uint8Array(video));
      if (id !== playlist) return new Response(null, { status: 404 });
      if (new Headers(options.headers).get('accept') === 'application/ans104')
        return new Response(new Uint8Array(item));
      // The leading space in a topic makes the plain cache response multipart.
      return new Response(gunzipSync(fixture(playlist + '.multipart.gz')), {
        headers: { 'content-type': 'multipart/form-data' },
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('plays the exact pieces when the plain playlist response is multipart', async () => {
    const blob = await verifiedVideoBlob(source, digest);
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.concat([header, video]))).toBe(true);
  });

  it('rejects a different digest in the upload', async () => {
    await expect(verifiedVideoBlob(source, piece)).rejects.toThrow('checksum mismatch');
  });

  it('rejects a damaged signature even when the playlist text matches', async () => {
    item[2] ^= 1;
    await expect(verifiedVideoBlob(source, digest)).rejects.toThrow();
  });
});
