import { expect, test as base, type APIRequestContext, type Page, type Request } from '@playwright/test';
import { DataItem } from 'warp-arbundles';
import { STORE_ITEM_PATH, STORE_VIDEO_PATH } from '../../../ui/util/nativeWrite.mjs';
import { injectWallet } from '../../scripts/injected-wallet.mjs';
import { testWallet } from '../../scripts/test-wallet.mjs';

type TestWallet = ReturnType<typeof testWallet>;

// Each browser context is one account: the wallet its pages sign with, which
// also signs the fixtures written through its request context.
const wallets = new WeakMap<APIRequestContext, TestWallet>();

export function walletOf(request: APIRequestContext): TestWallet {
  if (!wallets.has(request)) wallets.set(request, testWallet(process.env.TEST_WALLET_KIND || 'rsa'));
  return wallets.get(request);
}

export { expect };
export const test = base.extend({
  context: async ({ context }, use) => {
    const manifest = process.env.HYPERBEAM_MANIFEST_URL;
    base.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
    const { origin, hostname } = new URL(manifest);
    expect(hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    await injectWallet(context, walletOf(context.request));
    // Writes reach the node alone: dispatch stays with the test wallet.
    await context.route('**/*', async (route) => {
      const request = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.fallback();
      if (new URL(request.url()).origin !== origin) return route.abort();
      return route.fallback();
    });
    await use(context);
  },
});

// An item's tags as the node reads them, by lowercase name.
export function itemTags(request: Request) {
  return Object.fromEntries(
    new DataItem(request.postDataBuffer()).tags.map(({ name, value }) => [name.toLowerCase(), value])
  );
}

// An item the page stored, then dispatched with the rest of its action.
export async function waitForWrite(page: Page, matches: (tags: Record<string, string>) => boolean) {
  const store = await page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      [STORE_ITEM_PATH, STORE_VIDEO_PATH].includes(new URL(r.url()).pathname) &&
      matches(itemTags(r.request()))
  );
  expect(store.status()).toBe(200);
  const raw = store.request().postDataBuffer();
  const id = await new DataItem(raw).id;
  expect((await store.json()).commitments[id]['commitment-device']).toBe('ans104@1.0');
  const wallet = walletOf(page.context().request);
  await expect
    .poll(async () => {
      for (const bundle of wallet.dispatched)
        for (const item of bundle) if ((await item.id) === id) return Buffer.from(item.getRaw()).equals(raw);
      return false;
    }, 'Dispatched the stored bytes of ' + id)
    .toBe(true);
  return { id, tags: itemTags(store.request()) };
}
