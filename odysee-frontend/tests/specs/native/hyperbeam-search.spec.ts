import { expect, test } from '@playwright/test';

const manifest = process.env.HYPERBEAM_MANIFEST_URL;
test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated frontend.');

test('search shows resolved cards and drops failed hits while a read is pending', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const pending = Promise.withResolvers<void>();
  // Every hit is read by its own ID, a TxID or a message ID.
  const targets = page.waitForResponse('**/~search-index@1.0/query').then(async (response) => {
    const { ids: hits } = await response.json();
    return [hits[7], hits[11]];
  });
  await page.route('**/~cache@1.0/read**', async (route) => {
    const [held, failed] = await targets;
    const id = new URL(route.request().url()).searchParams.get('read');
    if (id === held) await pending.promise;
    if (id === failed) return route.fulfill({ status: 500, json: {} });
    await route.continue();
  });

  const cards = page.locator('section.search .claim-preview__wrapper');
  const titles = page.locator('section.search [data-hyperbeam-claim-id] .claim-preview__title');
  try {
    await page.goto(new URL('#/$/search?q=bitcoin', manifest).href, { waitUntil: 'domcontentloaded' });
    await expect(titles.first()).toBeVisible({ timeout: 15_000 });
    await expect(cards).toHaveCount(19);
    await expect(titles).toHaveCount(18);
  } finally {
    pending.resolve();
  }
  await expect(titles).toHaveCount(19);
});
