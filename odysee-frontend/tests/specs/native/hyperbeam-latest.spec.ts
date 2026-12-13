import { expect, test } from '@playwright/test';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
const channelId = 'fb364ef587872515f545a5b4b3182b58073f230f';

for (const route of ['latest/@veritasium:f', 'embed/@veritasium:f?feature=latest']) {
  test(`${route} searches for the resolved channel's newest upload`, async ({ page }) => {
    test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to a node manifest.');
    const query = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url() === new URL('/~search@1.0/query', manifest).href
    );
    await page.goto(`${manifest}/#/$/${route}`);
    const body = (await query).postDataJSON();
    expect(body.filter).toContain(`channel_claim_id IN ["${channelId}"]`);
    expect(body.sort).toEqual(['release_time:desc']);
    expect(body.limit).toBe(1);
  });
}
