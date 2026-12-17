import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData } from 'warp-arbundles';
import { generateWallet } from '../../build/arweave-manifest.mjs';

describe('channel-scoped upload links', () => {
  const id = 'a'.repeat(43);
  const upload = 'b'.repeat(43);
  const claimId = 'c'.repeat(40);

  beforeEach(() => {
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19524') });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    [`lbry://@creator#${id}/movie#${upload}`, upload],
    [`lbry://@creator#${claimId}/movie`, `~lbry@1.0/claims/${claimId}`],
    [`lbry://@creator#${claimId}`, `~lbry@1.0/claims/${claimId}`],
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
    const profile = await sign({ type: 'channel', name: 'creator' });
    const channel = await sign({ device: 'reference@1.0', 'reference-value': profile });
    const movie = await sign({
      Type: 'video',
      Title: 'Movie',
      name: 'movie',
      'media-type': 'video/mp4',
      'channel-id': channel,
      'data-id': id,
      'streaming-url': `/~cache@1.0/read/body?read=${id}`,
    });
    const reference = await sign({ device: 'reference@1.0', 'reference-value': movie });
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/~query@1.0/only')
        return Response.json(JSON.parse(options.body as string)['reference-value'] ? [reference] : [movie]);
      if (pathname === '/~query@1.0/graphql')
        return Response.json({ data: { transactions: { pageInfo: { hasNextPage: false }, edges: [] } } });
      const bytes = items.get(searchParams.get('read'));
      return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
    });
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const uri = `lbry://@creator#${channel}/movie`;
    const urls = [uri, uri + '#' + reference, uri + '#ab'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].claim_id).toBe(reference);
    expect(claims[urls[1]].claim_id).toBe(reference);
    expect(claims[urls[2]].error?.code).toBe('NOT_FOUND');
  });
});
