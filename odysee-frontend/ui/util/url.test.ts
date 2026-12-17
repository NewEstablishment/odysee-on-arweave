import { afterAll, beforeAll, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';

describe('share links', () => {
  const id = 'a'.repeat(43);
  const tx = 'b'.repeat(43);
  const page = `http://127.0.0.1:19572/${id}/?hb-node=http://127.0.0.1:19524`;
  let generateShareUrl: typeof import('./url').generateShareUrl;

  beforeAll(async () => {
    vi.stubGlobal('window', { location: new URL(page + '#/old') });
    ({ generateShareUrl } = await import('./url'));
  });

  afterAll(() => vi.unstubAllGlobals());

  it.each([
    [`lbry://immutable_${id}`, `/$/id/${id}`],
    [`lbry://@creator#${id}`, `/@creator:${id}`],
    [`lbry://immutable_${tx}.outputs.0`, `/$/id/${tx}/outputs/0`],
    ['lbry://@archive#bb/clip#a', '/@archive:bb/clip:a'],
  ])('keeps the page address and uses the route for %s', (uri, route) => {
    expect(generateShareUrl('http://127.0.0.1:19571', uri, '', false, false, 0, undefined, undefined)).toBe(
      page + '#' + route
    );
  });

  it('puts the start time in the player route', () => {
    const url = generateShareUrl(page, 'immutable_' + id, '', false, true, 12, undefined, undefined);
    expect(url).toBe(`${page}#/$/id/${id}?t=12`);
  });

  it('links to the comment inside the manifest route', async () => {
    const { sharePageUrl } = await import('./url');
    const path = `/$/id/${id}?lc=linked`;
    expect(sharePageUrl('http://127.0.0.1:19571', path)).toBe(page + '#' + path);
  });

  it('shares the exact stream even when it has a named URL', async () => {
    const { generateLbryContentUrl, generateShortShareUrl } = await import('./url');
    const claim = { value_type: 'stream', immutable_id: id, canonical_url: 'lbry://clip#a' } as unknown as Claim;
    const uri = generateLbryContentUrl(claim);
    const access = { signature: 'sig', signature_ts: '123' };
    expect(await generateShortShareUrl(page, uri, '', false, true, 0, undefined, access)).toBe(
      `${page}#/$/id/${id}?t=0&signature=sig&signature_ts=123`
    );
  });
});

describe('history share links', () => {
  const domain = 'http://127.0.0.1:19571';
  const uri = 'lbry://@archive#bb/clip#a';
  const access = { signature: 'sig', signature_ts: '123' };

  beforeAll(() => {
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19572/$/search?q=x') });
  });

  afterAll(() => vi.unstubAllGlobals());

  it('keeps the configured host and named claim path when sharing from search', async () => {
    const { generateLbryContentUrl, generateShareUrl } = await import('./url');
    const claim = { value_type: 'stream', canonical_url: uri, immutable_id: 'a'.repeat(43) } as unknown as Claim;
    const link = generateShareUrl(domain, generateLbryContentUrl(claim), '', false, true, 12, undefined, undefined);
    expect(link).toBe(domain + '/@archive:bb/clip:a?t=12');
  });

  it('shortens the signed link before adding playback time', async () => {
    const { generateShortShareUrl } = await import('./url');
    const service = (await import('../services/shortUrl')).default;
    const shorten = vi.spyOn(service, 'createFrom');
    const link = await generateShortShareUrl(domain, uri, '', false, true, 12, undefined, access);
    const signed = domain + '/@archive:bb/clip:a?signature=sig&signature_ts=123';
    expect(shorten).toHaveBeenCalledWith(signed);
    expect(link).toBe(signed + '&t=12');
    shorten.mockRestore();
  });
});
