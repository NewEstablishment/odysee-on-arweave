import { expect, test } from '@playwright/test';

const manifest = process.env.HYPERBEAM_MANIFEST_URL;
test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated frontend.');

for (const read of ['~cache@1.0/read?read=*', '~odysee-store@1.0/read?read=odysee/stream-id/*']) {
  test(`search shows resolved cards and drops failed hits while ${read} is pending`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const pending = Promise.withResolvers<void>();
    let reads = 0;
    await page.route(`**/${read}`, async (route) => {
      const index = reads++;
      if (index === 0) await pending.promise;
      if (index === 1) return route.fulfill({ status: 500, json: {} });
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
}
