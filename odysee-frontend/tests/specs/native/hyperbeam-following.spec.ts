import { SIGN_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';
import { walletCookie, writeMessage } from '../../scripts/stock-writes.mjs';
import { expect, test } from '@playwright/test';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');

test('Following paginates past unavailable locators and persists unfollow after refresh', async ({ page }) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
  test.setTimeout(180_000);
  const origin = new URL(manifest).origin;
  const creator = await walletCookie(origin);
  const stamp = Date.now();
  const profiles: { id: string; name: string }[] = [];
  const records: { id: string; title: string }[] = [];
  const requests: any[] = [];
  let emptyFirstPage = false;
  const write = async (data: any) => (await writeMessage(origin, data, creator)).id;
  for (const suffix of ['a', 'b']) {
    const name = `feed-${suffix}-${stamp}`;
    profiles.push({ id: await write({ type: 'channel', name }), name });
  }
  const dataId = await write({ body: 'Following acceptance media fixture' });
  for (let i = 0; i < 66; i++) {
    const profile = profiles[i % 2];
    const title = `Feed item ${String(i).padStart(2, '0')} ${stamp}`;
    const id = await write({
      schema: 'odysee-upload@1.0',
      type: 'upload',
      name: `feed-item-${i}-${stamp}`,
      title,
      'channel-id': profile.id,
      'channel-name': profile.name,
      'data-id': dataId,
      'content-type': 'video/mp4',
      media: 'video',
      nsfw: 0,
      timestamp: Math.floor(stamp / 1000) - i - 60,
    });
    records.push({ id, title });
  }
  // Keep the real query and cursor. Substitute stale locators for two
  // results to check that failures during hydration cannot break paging.
  await page.route('**/~search-index@1.0/query*', async (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const where = JSON.parse(request.where || '{}');
    if (where.tag || where.channel?.length !== 2 || request.limit < 24) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const result = await response.json();
    result.ids = result.ids.map((id: string) =>
      (emptyFirstPage && !request.cursor) || id === records[3].id || id === records[27].id ? 'z'.repeat(43) : id
    );
    await route.fulfill({ response, json: result });
  });
  await page.goto(`${manifest}/#/$/signup`);
  await page.locator('input[name="hyperbeam_name"]').fill(`feed-viewer-${stamp}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
  for (const profile of profiles) {
    await page.goto(`${manifest}/#/@${profile.name}:${profile.id}`);
    const followed = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === SIGN_ITEM_PATH &&
        (response.request().postData() || '').includes('odysee-subscription@1.0')
    );
    await page.getByTitle('Follow this channel', { exact: true }).first().click();
    expect((await followed).ok()).toBe(true);
    await expect(page.getByTitle('Unfollow this channel', { exact: true }).first()).toBeVisible();
  }
  await page.goto(`${manifest}/#/$/following`);
  const feed = page.locator('.main__channelsFollowing');
  await expect(feed.getByText(records[0].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await page.mouse.wheel(0, 20000);
  await expect.poll(() => requests.some((request) => request.cursor), { timeout: 20000 }).toBe(true);
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, 20000);
        return feed.getByText(records[65].title, { exact: true }).first().isVisible();
      },
      { timeout: 30000 }
    )
    .toBe(true);
  const newestTitles = await feed.locator('.claim-preview__title').allTextContents();
  expect(newestTitles.filter((title) => title.includes('Feed item')).map((title) => title.trim())).toEqual(
    records.filter((_, index) => index !== 3 && index !== 27).map((record) => record.title)
  );
  emptyFirstPage = true;
  await page.reload();
  // No visible first-page tiles and no scroll event: discovery must continue.
  await expect(feed.getByText(records[41].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  emptyFirstPage = false;
  await page.goto(`${manifest}/#/$/following?order=new&sort=old`);
  await expect(feed.getByText(records[65].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect
    .poll(
      async () => {
        const titles = await feed.locator('.claim-preview__title').allTextContents();
        return titles.find((title) => title.includes('Feed item'))?.trim();
      },
      { timeout: 20000 }
    )
    .toBe(records[65].title);
  expect(requests.some((request) => request.sort === 'oldest' && !JSON.parse(request.where).tag)).toBe(true);
  await page.goto(`${manifest}/#/$/following?order=new&sort=new`);
  await page.reload();
  await expect(feed.getByText(records[0].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await page.goto(`${manifest}/#/@${profiles[1].name}:${profiles[1].id}`);
  await page.getByTitle('Unfollow this channel', { exact: true }).first().click();
  const unfollowed = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === SIGN_ITEM_PATH &&
      (response.request().postData() || '').includes('"operation":"unfollow"')
  );
  await page.getByRole('button', { name: 'Unfollow', exact: true }).click();
  expect((await unfollowed).ok()).toBe(true);
  await expect(page.getByTitle('Follow this channel', { exact: true }).first()).toBeVisible();
  requests.length = 0;
  await page.goto(`${manifest}/#/$/following`);
  await expect(feed.getByText(records[0].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect(feed.getByText(records[1].title, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(feed.getByText(records[0].title, { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect(feed.getByText(records[1].title, { exact: true })).toHaveCount(0);
  const feedRequests = requests.filter((request) => request.limit >= 24 && !JSON.parse(request.where).tag);
  expect(feedRequests.length).toBeGreaterThan(0);
  for (const request of feedRequests) {
    expect(JSON.parse(request.where).channel).toBe(profiles[0].id);
    expect(request.cursor).toBeUndefined();
  }
});
