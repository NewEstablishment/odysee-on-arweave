import { DataItem } from 'warp-arbundles';
import { STORE_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';
import { expect, test, itemTags, waitForWrite } from './test';
import { localManifestAssets } from './local-manifest-assets';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
test('preference saves recover from temporary exact-read unavailability without reposting', async ({ page }) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to a disposable node.');
  test.setTimeout(120_000);
  await localManifestAssets(page.context(), manifest);
  await page.goto(`${manifest}/#/$/signup`);
  await page.locator('input[name="hyperbeam_name"]').fill(`pref-retry-${Date.now()}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
  const relays = new Set<string>();
  const records = new Map<string, { schema: string; failedReads: number; successfulReads: number }>();
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== new URL(manifest).origin) return route.fallback();
    if (request.method() === 'POST' && ['/~relay@1.0/call', STORE_ITEM_PATH].includes(url.pathname)) {
      const tags = itemTags(request);
      if (tags.schema === 'odysee-preferences@1.0' || tags['reference-type'] === 'odysee-preferences') {
        const id = await new DataItem(request.postDataBuffer()).id;
        if (url.pathname === '/~relay@1.0/call') {
          expect(relays.has(id)).toBe(false);
          relays.add(id);
          return route.fallback();
        }
        expect(relays.has(id)).toBe(true);
        expect(records.has(id)).toBe(false);
        records.set(id, { schema: tags.schema || 'reference', failedReads: 0, successfulReads: 0 });
      }
      return route.fallback();
    }
    const record = records.get(url.searchParams.get('read') || '');
    if (request.method() === 'GET' && record) {
      if (record.failedReads < 2) {
        record.failedReads++;
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"temporary test outage"}',
        });
      }
      const response = await route.fetch();
      if (response.ok()) record.successfulReads++;
      return route.fulfill({ response });
    }
    return route.fallback();
  });
  await Promise.all([
    waitForWrite(page, (tags) => tags.schema === 'odysee-preferences@1.0'),
    waitForWrite(page, (tags) => tags['reference-type'] === 'odysee-preferences'),
    page
      .getByRole('button', { name: /^(Dark|Light)$/ })
      .first()
      .click(),
  ]);
  await expect
    .poll(() => [...records.values()].filter((record) => record.successfulReads > 0).length, { timeout: 30000 })
    .toBe(2);
  expect(relays.size).toBe(2);
  expect(records.size).toBe(2);
  expect([...records.values()].map((record) => record.schema).sort()).toEqual(['odysee-preferences@1.0', 'reference']);
  expect([...records.values()].every((record) => record.failedReads === 2)).toBe(true);
  await expect(page.getByText('Failed to synchronize settings', { exact: false })).toHaveCount(0);
});
