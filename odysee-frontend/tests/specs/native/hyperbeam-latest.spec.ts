import { expect, test } from '@playwright/test';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
const channelId = 'fb364ef587872515f545a5b4b3182b58073f230f';

for (const route of ['latest/@veritasium:f', 'embed/@veritasium:f?feature=latest']) {
  test(`${route} searches for the resolved channel's newest upload`, async ({ page }) => {
    test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to a node manifest.');
    const query = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url() === new URL('/~search-index@1.0/query', manifest).href
    );
    await page.goto(`${manifest}/#/$/${route}`);
    const body = (await query).postDataJSON();
    expect(JSON.parse(body.where)['signing-channel-id']).toBe(channelId);
    expect(body.sort).toBe('newest');
    expect(body.limit).toBe(1);
  });
}
