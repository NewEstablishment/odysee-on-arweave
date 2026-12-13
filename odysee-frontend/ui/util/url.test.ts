import { afterAll, beforeAll, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';

describe('share links', () => {
  const id = 'a'.repeat(43);
  const outpoint = 'b'.repeat(64);
  const page = `http://127.0.0.1:19572/${id}/?hb-node=http://127.0.0.1:19524`;
  let generateShareUrl: typeof import('./url').generateShareUrl;

  beforeAll(async () => {
    vi.stubGlobal('window', { location: new URL(page) });
    ({ generateShareUrl } = await import('./url'));
  });

  afterAll(() => vi.unstubAllGlobals());

  it.each([
    [`lbry://immutable_${id}`, `/$/id/${id}`],
    [`lbry://@creator#${id}`, `/@creator:${id}`],
    [`lbry://out_${outpoint}_0`, `/$/id/${outpoint}:0`],
    ['lbry://@archive#bb/clip#a', '/@archive:bb/clip:a'],
  ])('keeps the page address and uses the route for %s', (uri, route) => {
    expect(generateShareUrl(page + '#/old', uri, '', false, false, 0, undefined, undefined)).toBe(page + '#' + route);
  });

  it('puts the start time in the player route', () => {
    const url = generateShareUrl(page, 'immutable_' + id, '', false, true, 12, undefined, undefined);
    expect(url).toBe(`${page}#/$/id/${id}?t=12`);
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
