import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData } from 'warp-arbundles';
import { generateWallet } from '../../build/arweave-manifest.mjs';

describe('channel-scoped upload links', () => {
  const id = 'a'.repeat(43);
  const upload = 'b'.repeat(43);
  const outpoint = 'out_' + 'c'.repeat(64) + '_0';

  beforeEach(() => {
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19524') });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    [`lbry://@creator#${id}/movie#${upload}`, upload],
    [`lbry://@creator#${outpoint}/movie`, `odysee/claim/lbry://@creator#${outpoint}/movie`],
    [`lbry://@creator#${outpoint}`, `odysee/channel/lbry://@creator#${outpoint}`],
  ])('shows the restriction from the selected store for %s', async (uri, read) => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (new URL(url).searchParams.get('read') === read)
        return Response.json({ body: 'Restricted by this node' }, { status: 451 });
      return Response.json([]);
    });
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const claims = await fetchHyperbeamResolve({ urls: [uri] });
    expect(claims[uri].hyperbeam?.content_restriction).toMatchObject({
      status: 451,
      message: 'Restricted by this node',
    });
  });

  it('does not substitute a same-name upload for a modified stream', async () => {
    const signer = new ArweaveSigner(generateWallet());
    const items = new Map<string, Uint8Array>();
    async function sign(fields: Record<string, string>) {
      const tags = Object.entries(fields).map(([name, value]) => ({ name, value }));
      const item = createData('', signer, { tags });
      await item.sign(signer);
      const id = await item.id;
      items.set(id, item.getRaw());
      return id;
    }
    const channel = await sign({ type: 'channel', name: 'creator' });
    const movie = await sign({
      type: 'upload',
      schema: 'odysee-upload@1.0',
      name: 'movie',
      'channel-id': channel,
      'data-id': id,
    });
    vi.stubGlobal('fetch', async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/~query@1.0/only') return Response.json([movie]);
      const bytes = items.get(searchParams.get('read'));
      return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
    });
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const uri = `lbry://@creator#${channel}/movie`;
    const urls = [uri, uri + '#' + movie, uri + '#ab'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].claim_id).toBe(movie);
    expect(claims[urls[1]].claim_id).toBe(movie);
    expect(claims[urls[2]].error?.code).toBe('NOT_FOUND');
  });
});
