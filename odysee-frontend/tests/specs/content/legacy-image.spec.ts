import { expect, test } from '@playwright/test';

const manifest = process.env.HYPERBEAM_MANIFEST_URL;
test('a legacy image renders on the first visit without playing a video', async ({ page }) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to a node-served manifest.');
  const image = 'the-harp-kept-in-giltwood:c205fccb937479cd765572ca36c5d21e28dbd391';
  await page.goto(new URL(`#/${image}`, manifest).href);
  const viewer = page.locator('main .file-render img[src*="/lbry/"]');
  await expect(viewer).toBeVisible({ timeout: 30000 });
  await expect.poll(() => viewer.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});
