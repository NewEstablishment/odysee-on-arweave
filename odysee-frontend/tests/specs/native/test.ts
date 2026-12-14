import { expect, test as base, type Page, type Request } from '@playwright/test';
import { DataItem } from 'warp-arbundles';
import { STORE_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';
import { checkBundler } from '../../scripts/stock-bundler.mjs';

export { expect };
export const test = base.extend({
  context: async ({ context }, use) => {
    const manifest = process.env.HYPERBEAM_MANIFEST_URL;
    base.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
    const { origin, hostname } = new URL(manifest);
    expect(hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const bundler = await checkBundler(origin);
    await context.route('**/*', async (route) => {
      const request = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.fallback();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/~relay@1.0/call') {
        expect(request.url()).toBe(bundler.url);
        await bundler.credit(request.postDataBuffer());
      }
      return route.fallback();
    });
    await use(context);
  },
});

export function itemTags(request: Request) {
  return Object.fromEntries(new DataItem(request.postDataBuffer()).tags.map(({ name, value }) => [name, value]));
}

export async function waitForWrite(page: Page, matches: (tags: Record<string, string>) => boolean) {
  const receipt = (path: string) =>
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path && matches(itemTags(r.request()))
    );
  const [relay, store] = await Promise.all([receipt('/~relay@1.0/call'), receipt(STORE_ITEM_PATH)]);
  expect(relay.status()).toBe(200);
  expect(store.status()).toBe(200);
  const raw = relay.request().postDataBuffer();
  const id = await new DataItem(raw).id;
  expect(relay.headers().id).toBe(id);
  expect(store.request().postDataBuffer().equals(raw), 'Stored the relayed bytes for ' + id).toBe(true);
  expect((await store.json()).commitments[id]['commitment-device']).toBe('ans104@1.0');
  return { id, tags: itemTags(relay.request()) };
}
