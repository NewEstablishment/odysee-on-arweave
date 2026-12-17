import { afterEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { nativeUploadItem, nativeUploadSearchFields, normalizeNativeUpload } from './nativeUploads';
import { referenceTombstone } from './nativeReferences';
import { walletSigner } from './walletSigner';

const data = 'D'.repeat(43);
const content = { data_id: data };
const rootMessage = nativeUploadItem({ name: 'example', media_type: 'video/mp4' }, content, { title: 'Example' });
const root = normalizeNativeUpload(rootMessage);
const mature = nativeUploadItem(root.source, root.content, { ...root.metadata, tags: ['news', '  MaTuRe '] });
const edited = normalizeNativeUpload(mature);
const clear = nativeUploadItem(root.source, root.content, { ...edited.metadata, tags: [] });
const deletion = referenceTombstone('R'.repeat(43));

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
    it('wallet ANS-104 tags for ' + label, async () => {
      const signDataItem = vi.fn().mockRejectedValue(new Error('Stopped at wallet signing request'));
      const address = 'A'.repeat(43);
      const unused = vi.fn();
      vi.stubGlobal('fetch', unused);
      vi.stubGlobal('window', {
        arweaveWallet: {
          signDataItem,
          getActiveAddress: () => address,
          connect: unused,
          getActivePublicKey: unused,
          dispatch: unused,
          decrypt: unused,
        },
      });
      const signer = walletSigner('', { provider: 'wander', address }, unused);
      await expect(signer.write((write) => write(message, 'upload'))).rejects.toThrow(
        'Stopped at wallet signing request'
      );
      expect(unused).not.toHaveBeenCalled();
      const tags: Array<{ name: string; value: string }> = signDataItem.mock.calls[0][0].tags;
      expect(tags.filter(({ name }) => name === 'media' || name === 'nsfw')).toEqual(
        Object.entries(expected).map(([name, value]) => ({ name, value: String(value) }))
      );
    });
  }
});
