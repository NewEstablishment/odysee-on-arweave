import { SIGN_ITEM_PATH, STORE_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';
import { expect, test, itemTags, waitForWrite } from './test';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');

for (const visibility of ['private', 'public']) {
  test(`${visibility} playlist deletion preserves exact history and survives refresh`, async ({
    page,
    browser,
    context,
  }) => {
    test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
    test.setTimeout(120_000);
    const title = `${visibility}-delete-${Date.now()}`;
    await page.goto(`${manifest}/#/$/signup`);
    await page.locator('input[name="hyperbeam_name"]').fill(title);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
    await page.goto(`${manifest}/#/$/playlists`);
    await page
      .getByRole('button', { name: /^(New Playlist|Create a Playlist)$/ })
      .first()
      .click();
    await page.locator('input[name="new_collection"]').fill(title);
    if (visibility === 'public') await page.locator('label[for="new_collection_public"]').click();
    const initResponse = waitForWrite(
      page,
      (tags) => tags['reference-type'] === 'odysee-playlist' && !tags['reference-id']
    );
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    const { id: referenceId, tags } = await initResponse;
    const snapshotId = tags['reference-value'];
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 20000 });
    const stableUrl = `${manifest}/#/$/playlist/${referenceId}`;
    await page.goto(stableUrl);
    await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible({ timeout: 20000 });
    await page.locator('.collection-header__actions .menu__button').click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
    await page.getByRole('dialog', { name: 'Confirm Playlist Delete' }).getByRole('textbox').fill(title);
    // Expire warm successful preflight reads before the outage. After restoring
    // networking, retry must finish before a poisoned 30-second entry expires.
    await page.waitForTimeout(31000);
    let offlineWrites = 0;
    const countWrites = (request) => {
      if (
        request.method() === 'POST' &&
        [SIGN_ITEM_PATH, '/~relay@1.0/call', STORE_ITEM_PATH].includes(new URL(request.url()).pathname)
      )
        offlineWrites++;
    };
    page.on('request', countWrites);
    await context.setOffline(true);
    try {
      await expect(page.getByText('You are offline. Check your internet connection.', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(
        page
          .getByText('Could not verify playlist ownership. Check your connection and sign-in, then retry.', {
            exact: true,
          })
          .first()
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
      await expect(page.getByRole('dialog', { name: 'Confirm Playlist Delete' })).toBeVisible();
      expect(offlineWrites).toBe(0);
    } finally {
      await context.setOffline(false);
      page.off('request', countWrites);
    }
    const onlineAt = Date.now();
    if (visibility === 'public') {
      // The deletion snapshot relays first. Refuse the reference update once.
      let refused = false;
      await page.route(
        (url) => url.pathname === '/~relay@1.0/call',
        async (route) => {
          if (refused || itemTags(route.request())['playlist-state'] !== 'deleted') return route.fallback();
          refused = true;
          await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"test unavailable"}' });
        }
      );
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled({ timeout: 20000 });
      await expect(page.getByRole('dialog', { name: 'Confirm Playlist Delete' })).toBeVisible();
      expect(refused).toBe(true);
      await expect(page).toHaveURL(stableUrl);
    }
    const deletionResponse = waitForWrite(page, (tags) => tags['playlist-state'] === 'deleted');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await deletionResponse;
    await expect(page).toHaveURL(/#\/\$\/playlists$/, { timeout: 20000 });
    expect(Date.now() - onlineAt).toBeLessThan(30000);
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await page.goto(stableUrl);
    await expect(page.getByRole('heading', { name: 'Playlist deleted' })).toBeVisible({ timeout: 20000 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Playlist deleted' })).toBeVisible({ timeout: 20000 });
    await page.goto(`${manifest}/#/$/playlist/${snapshotId}`);
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 20000 });
    // A fresh reader has neither optimistic Redux state nor locator hints.
    const reader = await browser.newContext();
    try {
      const visitor = await reader.newPage();
      await visitor.goto(stableUrl);
      await expect(visitor.getByRole('heading', { name: 'Playlist deleted' })).toBeVisible({ timeout: 20000 });
      if (visibility === 'public') {
        await visitor.goto(`${manifest}/#/$/playlist/${snapshotId}`);
        await expect(visitor.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 20000 });
      }
    } finally {
      await reader.close();
    }
  });
}
