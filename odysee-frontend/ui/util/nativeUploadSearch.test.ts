import { afterEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { nativeUploadItem, nativeUploadSearchFields, normalizeNativeUpload } from './nativeUploads';
import { referenceTombstone } from './nativeReferences';
import { walletSigner } from './walletSigner';

const data = 'D'.repeat(43);
const content = { data_id: data, streaming_url: `/~cache@1.0/read/body?read=${data}` };
const rootMessage = nativeUploadItem({ name: 'example', media_type: 'video/mp4' }, content, { title: 'Example' });
const root = normalizeNativeUpload(rootMessage);
const mature = nativeUploadItem(root.source, root.content, { ...root.metadata, tags: ['news', '  MaTuRe '] });
const edited = normalizeNativeUpload(mature);
const clear = nativeUploadItem(root.source, root.content, { ...edited.metadata, tags: [] });
const deletion = referenceTombstone('R'.repeat(43));
const bundlerPath = '/~meta@1.0/info/bundler-ans104';
const bundler = 'http://127.0.0.1:19544';

describe('signed upload filters', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the MIME major type and exact, trimmed tag names', () => {
    expect(nativeUploadSearchFields([' News ', ' NsFw '], 'AuDio/aac')).toEqual({ media: 'audio', nsfw: 1 });
    expect(nativeUploadSearchFields(['immature', 'nsfw-ish'], 'text/markdown')).toEqual({ media: 'text', nsfw: 0 });
    expect(nativeUploadSearchFields(undefined, 'image/png')).toEqual({ media: 'image', nsfw: 0 });
    expect(nativeUploadItem(edited.source, edited.content, { ...edited.metadata, title: 'Another title' }).nsfw).toBe(
      1
    );
  });

  for (const [label, message, expected] of [
    ['root', rootMessage, { media: 'video', nsfw: 0 }],
    ['mature edit', mature, { media: 'video', nsfw: 1 }],
    ['clear', clear, { media: 'video', nsfw: 0 }],
    ['delete', deletion, {}],
  ] as const) {
    it('Gateway payload for ' + label, async () => {
      // Name a bundler, then stop at the signing request.
      const sign = vi
        .fn()
        .mockImplementation(async (url: string) =>
          url.endsWith(bundlerPath) ? new Response(bundler) : new Response(null, { status: 418 })
        );
      vi.stubGlobal('fetch', sign);
      await expect(walletSigner('').write(message, 'upload')).rejects.toThrow('Gateway Wallet upload failed (418)');
      const { payload } = JSON.parse(sign.mock.calls.at(-1)?.[1].body);
      expect(Object.fromEntries(Object.entries(payload).filter(([key]) => key === 'media' || key === 'nsfw'))).toEqual(
        expected
      );
    });

    it('wallet ANS-104 tags for ' + label, async () => {
      const signDataItem = vi.fn().mockRejectedValue(new Error('Stopped at wallet signing request'));
      const address = 'A'.repeat(43);
      vi.stubGlobal('fetch', async () => new Response(bundler));
      vi.stubGlobal('window', { arweaveWallet: { signDataItem, getActiveAddress: () => address, connect: vi.fn() } });
      const signer = walletSigner('', { provider: 'wander', address });
      await expect(signer.write(message, 'upload')).rejects.toThrow('Stopped at wallet signing request');
      const tags: Array<{ name: string; value: string }> = signDataItem.mock.calls[0][0].tags;
      expect(tags.filter(({ name }) => name === 'media' || name === 'nsfw')).toEqual(
        Object.entries(expected).map(([name, value]) => ({ name, value: String(value) }))
      );
    });
  }
});
