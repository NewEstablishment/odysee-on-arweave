import { afterEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import {
  nativeUploadRevisionMessage,
  nativeUploadSearchFields,
  normalizeNativeUploadRevision,
} from './nativeUploadRevisions';
import { walletSigner } from './walletSigner';

const rootMessage = {
  schema: 'odysee-upload@1.0',
  type: 'upload',
  name: 'example',
  'media-type': 'video/mp4',
  'data-id': 'data',
  ...nativeUploadSearchFields([], 'video/mp4'),
};
const root = normalizeNativeUploadRevision(rootMessage, 'root', 'owner');
const mature = nativeUploadRevisionMessage(root, root, { tags: ['news', '  MaTuRe '] }, 'edit');
const edited = normalizeNativeUploadRevision(mature, 'edit', 'owner');
const clear = nativeUploadRevisionMessage(root, edited, { tags: [] }, 'edit');
const cleared = normalizeNativeUploadRevision(clear, 'clear', 'owner');
const deletion = nativeUploadRevisionMessage(root, cleared, {}, 'delete');
const bundlerPath = '/~meta@1.0/info/bundler-ans104';
const bundler = 'http://127.0.0.1:19544';

describe('signed upload filters', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the MIME major type and exact, trimmed tag names', () => {
    expect(nativeUploadSearchFields([' News ', ' NsFw '], 'AuDio/aac')).toEqual({ media: 'audio', nsfw: 1 });
    expect(nativeUploadSearchFields(['immature', 'nsfw-ish'], 'text/markdown')).toEqual({ media: 'text', nsfw: 0 });
    expect(nativeUploadSearchFields(undefined, 'image/png')).toEqual({ media: 'image', nsfw: 0 });
    expect(nativeUploadRevisionMessage(root, edited, { title: 'Another title' }, 'edit').nsfw).toBe(1);
  });

  for (const [label, message, expected] of [
    ['root', rootMessage, { media: 'video', nsfw: 0 }],
    ['mature edit', mature, { nsfw: 1 }],
    ['clear', clear, { nsfw: 0 }],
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
