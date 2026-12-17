import { expect, test } from '@playwright/test';
import { lbryOutpointCommitmentId } from '../../../ui/util/lbryCommitment';

const manifest = process.env.HYPERBEAM_MANIFEST_URL;
test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated frontend.');

for (const device of ['~cache@1.0', '~odysee-store@1.0']) {
  test(`search shows resolved cards and drops failed hits while a ${device} read is pending`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const pending = Promise.withResolvers<void>();
    const targets = page.waitForResponse('**/~search-index@1.0/query').then(async (response) => {
      const { ids: hits } = await response.json();
      return Promise.all(
        [hits[7], hits[11]].map((outpoint: string) => {
          if (device === '~odysee-store@1.0') return `odysee/stream-id/${outpoint}`;
          const [txid, nout] = outpoint.split(':');
          return lbryOutpointCommitmentId(txid, Number(nout));
        })
      );
    });
    await page.route(`**/${device}/read?**`, async (route) => {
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
}
