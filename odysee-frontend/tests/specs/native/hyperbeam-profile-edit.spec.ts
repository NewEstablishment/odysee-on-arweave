import { writeFixture } from './stock-writes';
import { referenceSetMessage } from '../../../ui/util/nativeReferences';
import { STORE_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';
import { expect, test, itemTags, waitForWrite } from './test';
import path from 'node:path';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
test('profile metadata and images keep identity, reject unauthorized and stale sets', async ({ page, browser }) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to the isolated manifest.');
  test.setTimeout(180_000);
  const handle = `profile-${Date.now()}`;
  await page.goto(`${manifest}/#/$/signup`);
  await page.locator('input[name="hyperbeam_name"]').fill(handle);
  // The channel is a reference@1.0 init naming its first profile item.
  const signup = waitForWrite(page, (tags) => tags.device === 'reference@1.0');
  await page.getByRole('button', { name: 'Create account' }).click();
  const rootId = (await signup).id;
  await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
  const channel = `${manifest}/#/@${handle}:${rootId}`;
  const editor = `${channel}?view=edit`;
  await page.goto(editor);
  await expect(page.locator('input[name="profile_display_name"]')).toBeVisible({ timeout: 30000 });
  await page.locator('input[name="profile_display_name"]').fill('Profile QA title');
  await page.getByRole('combobox', { name: 'Bio', exact: true }).fill('Profile QA biography');
  const imagePath = path.resolve('ui/component/channelThumbnail/gerbil.png');
  await page
    .locator('#profile_avatar_id')
    .setInputFiles({ name: 'not-an-image.png', mimeType: 'image/png', buffer: Buffer.from('<script>bad</script>') });
  await expect(page.getByRole('alert')).toContainText('Choose a PNG, JPEG or WebP image.');
  await page.locator('#profile_avatar_id').setInputFiles(imagePath);
  await expect(page.getByRole('img', { name: 'Avatar preview' })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toBeEnabled();
  await page.locator('#profile_banner_id').setInputFiles(imagePath);
  await expect(page.getByRole('img', { name: 'Banner preview' })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toBeEnabled();
  await page.screenshot({ path: '/tmp/odysee-profile-editor.png', fullPage: true });
  // The node refuses the profile item, past the page's own retries.
  let failing = true;
  await page.route(
    (url) => url.pathname === STORE_ITEM_PATH,
    async (route) => {
      if (!failing || itemTags(route.request()).type !== 'channel') return route.fallback();
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"test unavailable"}' });
    }
  );
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('503', { timeout: 20000 });
  failing = false;
  await expect(page.locator('input[name="profile_display_name"]')).toHaveValue('Profile QA title');
  // An edit is a new profile item, then a set on the channel.
  const write = waitForWrite(page, (tags) => tags.type === 'channel');
  const set = waitForWrite(page, (tags) => tags['reference-id'] === rootId);
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  const { id: versionId, tags: payload } = await write;
  delete payload['ao-types'];
  expect(payload.name).toBe(handle);
  expect(payload.description).toBe('Profile QA biography');
  const { tags: setTags } = await set;
  expect(setTags['reference-value']).toBe(versionId);
  await expect(page).not.toHaveURL(/view=edit/, { timeout: 30000 });
  await page.goto(channel);
  await expect(page.getByText('Profile QA title', { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await page.reload();
  await expect(page.getByText('Profile QA title', { exact: true }).first()).toBeVisible({ timeout: 30000 });
  // A manifest page reads an item by its plain ID.
  const avatar = page.locator(`img[src$="/${payload['avatar-id']}"]`).first();
  await expect(avatar).toBeVisible();
  await expect.poll(() => avatar.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const reader = await browser.newContext();
  try {
    const visitor = await reader.newPage();
    await visitor.goto(channel);
    await expect(visitor.getByText('Profile QA title', { exact: true }).first()).toBeVisible({ timeout: 30000 });
    await visitor.goto(editor);
    await expect(visitor.locator('input[name="profile_display_name"]')).toHaveCount(0);
    // Generic storage accepts another wallet's set; the channel's authority does not change.
    const foreignItem = await writeFixture(reader.request, new URL(manifest).origin, {
      ...payload,
      title: 'Foreign profile takeover',
    });
    await writeFixture(
      reader.request,
      new URL(manifest).origin,
      referenceSetMessage(rootId, foreignItem, Date.now() + 60_000)
    );
    await visitor.goto(channel);
    await expect(visitor.getByText('Profile QA title', { exact: true }).first()).toBeVisible({ timeout: 30000 });
    await expect(visitor.getByText('Foreign profile takeover')).toHaveCount(0);
  } finally {
    await reader.close();
  }
  // The owner's set with an older timestamp than the head does not move it.
  const staleItem = await writeFixture(page.request, new URL(manifest).origin, {
    ...payload,
    title: 'Stale profile update',
  });
  await writeFixture(page.request, new URL(manifest).origin, referenceSetMessage(rootId, staleItem, 1));
  await page.goto(editor);
  await expect(page.locator('input[name="profile_display_name"]')).toHaveValue('Profile QA title', { timeout: 30000 });
  await page.locator('input[name="profile_display_name"]').fill('Final profile title');
  await page.getByRole('combobox', { name: 'Bio', exact: true }).fill('');
  await page.getByRole('button', { name: 'Remove avatar' }).click();
  await page.getByRole('button', { name: 'Remove banner' }).click();
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page).not.toHaveURL(/view=edit/, { timeout: 30000 });
  await page.goto(editor);
  await expect(page.locator('input[name="profile_display_name"]')).toHaveValue('Final profile title', {
    timeout: 30000,
  });
  await expect(page.getByRole('combobox', { name: 'Bio', exact: true })).toHaveValue('');
  await expect(page.getByRole('img', { name: 'Avatar preview' })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Banner preview' })).toHaveCount(0);
  // Any profile item of the channel shows the channel's head.
  await page.goto(`${manifest}/#/$/id/${versionId}`);
  await expect(page.getByText('Final profile title', { exact: true }).first()).toBeVisible({ timeout: 30000 });
});
