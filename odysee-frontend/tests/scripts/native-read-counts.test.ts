import { afterEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';

const origin = process.env.HYPERBEAM_BASE_URL;
const uploads = {
  'http://127.0.0.1:19523': {
    linked: 'C3g0uJdC0uduyhaD9PnWj-daeBlOM0403dUSBP-jChI',
    browser: 'LQ8rZ8vs-t6QM8qwZFTr5O9PrUHCSLHZG3qjNEox7-Q',
  },
  'http://127.0.0.1:19524': {
    gateway: 'R1ZyEge_kqIhGgDJFeLf86eAGqhHlB3mYVe4n5OQn3M',
    browser: 'Y6NbmJ1qeYzo94jbmtlgLIvPh3uIyegSWB7pxIxqWCw',
  },
};

// Run the same cold reads against both revisions of the page.
describe.runIf(uploads[origin])('candidate reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  for (const [wallet, id] of Object.entries(uploads[origin] || {})) {
    it.each(['comment', 'upload'])(wallet + ' %s', async (kind) => {
      vi.stubGlobal('window', { location: new URL(origin) });
      const request = globalThis.fetch;
      let gets = 0;
      vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
        const { origin: host, pathname } = new URL(url);
        const method = options.method || 'GET';
        if (
          host !== origin ||
          !['GET /~cache@1.0/read', 'GET /~cache@1.0/read/verify', 'POST /~query@1.0/only'].includes(
            method + ' ' + pathname
          )
        )
          throw new Error('Unexpected request');
        if (method === 'GET') gets++;
        return request(url, { ...options, credentials: 'omit', redirect: 'error' });
      });

      const page = await import('../../ui/util/hyperbeam');
      if (kind === 'comment') {
        const list = await page.fetchHyperbeamCommentList({ claim_id: id });
        if (wallet === 'linked') return expect(list.items).toEqual([]);
        expect(list.items[0].comment).toContain('Watching');
        expect(list.items[0].channel_name).toContain('viewer-');
      } else {
        const uri = 'lbry://immutable_' + id;
        const claim = (await page.fetchHyperbeamResolve({ urls: [uri] }))[uri];
        if (wallet === 'linked') return expect(claim.error.code).toBe('NOT_FOUND');
        expect(claim.value.title).toContain('Candidate');
        expect(claim.signing_channel.name).toContain('@viewer-');
      }
      console.log(wallet, kind, gets, 'GETs');
    });
  }
});
