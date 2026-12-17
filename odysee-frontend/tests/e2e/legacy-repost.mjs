// node tests/e2e/legacy-repost.mjs <local manifest URL>
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';

const home = new URL(process.argv[2]);
assert.equal(home.hostname, '127.0.0.1');
home.hash = '/Dubstar---Stars-(AI-scaled-HD-Rip):d899f19412fe63880cbf073d70d5e777351b6342';
const target = '78800e9e84b359438cf5117f5d6998ea2f18d333';
const outpoint = '70c038427139a1b9a9b7cf2f8c39f4a059c52ad1a2aff977fa2014c1fbd7fe4d:0';

for (const status of [200, 404, 451]) {
  const browser = await chromium.launch({
    args: process.platform === 'darwin' ? ['--single-process', '--no-zygote', '--disable-gpu'] : [],
  });
  try {
    const page = await browser.newPage();
    let requested = false;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== home.origin) return route.abort();
      if (url.searchParams.get('read') === '~lbry@1.0/claims/' + target) {
        requested = true;
        if (status === 404) return route.fulfill({ status });
        if (status === 451) return route.fulfill({ status, json: { body: 'Restricted by this node' } });
      }
      return route.continue();
    });
    await page.goto(home.href, { waitUntil: 'domcontentloaded' });
    const expected = {
      200: 'Dubstar - Stars (AI scaled HD Rip)',
      404: 'No Content Found',
      451: 'Content unavailable',
    }[status];
    await page.getByText(expected, { exact: true }).or(page.getByText('Aw shucks!')).first().waitFor();
    await expect(page.locator('body')).not.toContainText('Aw shucks!');
    await expect(page.locator('main')).toContainText(expected);
    assert(requested, 'Missing target lookup');
    if (status === 451) await expect(page.locator('main')).toContainText('Restricted by this node');
    if (status === 200) {
      await expect(page.locator('main')).toContainText('@VTM');
      const channels = await page.evaluate((id) => {
        const repost = window.store.getState().claims.byId[id];
        return [repost.signing_channel?.claim_id, repost.reposted_claim.signing_channel?.claim_id];
      }, home.hash.split(':').pop());
      assert.deepEqual(channels, [
        'be8a681efd5302f4fdc27fbf3b04ea51b6afdf78',
        'ef6ef055b4319e33cd5275d6ba39d7db5e4cadb4',
      ]);
      const player = page.locator('video:visible').first();
      await expect(player).toHaveAttribute('src', new RegExp(outpoint));
      await player.evaluate((video) => video.play());
      await expect.poll(() => player.evaluate((video) => video.currentTime), { timeout: 45000 }).toBeGreaterThan(1);
    }
    console.log('PASS', expected);
  } finally {
    await browser.close();
  }
}
