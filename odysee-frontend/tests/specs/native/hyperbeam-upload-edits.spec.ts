import { writeFixture, writeUploadFixture } from './stock-writes';
import { expect, test, waitForWrite } from './test';
import { localManifestAssets } from './local-manifest-assets';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
test('native upload edit sets the reference, clears metadata, refreshes, and preserves exact history', async ({
  page,
}) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
  test.setTimeout(120_000);
  const suffix = Date.now().toString(36);
  await localManifestAssets(page.context(), manifest);
  await page.goto(`${manifest}/#/$/signup`);
  await page.locator('input[name="hyperbeam_name"]').fill(`upload-test-${suffix}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
  const origin = new URL(manifest).origin;
  const dataId = await writeFixture(page.request, origin, Buffer.alloc(256));
  const { item, reference } = await writeUploadFixture(
    page.request,
    origin,
    { name: `edit-${suffix}`, media_type: 'video/mp4' },
    {
      title: `Original ${suffix}`,
      description: 'Description to clear',
      tags: ['revision-regression'],
      languages: ['fr'],
    },
    dataId,
    100
  );
  await page.goto(`${manifest}/#/$/id/${reference}`);
  await expect(page.getByText(`Original ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.locator('input[name="content_title"]').fill(`Edited ${suffix}`);
  await page.getByRole('textbox', { name: /What is your content about/ }).fill('');
  await page.locator('input[name="content_title"]').blur();
  // Entering the wizard must remove the floating player without a manual
  // close or forced click; it previously intercepted the Next button.
  await expect(page.locator('.content__viewer--floating')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // An edit is a new item with the same content, then a set naming it.
  const edited = waitForWrite(page, (tags) => tags.title === `Edited ${suffix}`);
  const set = waitForWrite(page, (tags) => tags['reference-id'] === reference);
  await page.locator('.publish-wizard__footer').getByRole('button', { name: 'Update', exact: true }).click();
  const { id: editId, tags: edit } = await edited;
  expect(edit.description).toBe('');
  expect(edit['data-id']).toBe(dataId);
  expect(edit['topic:revision-regression']).toBe('revision-regression');
  expect(edit['language:fr']).toBe('fr');
  expect(edit.languages).toBeUndefined();
  const { tags: pointer } = await set;
  expect(pointer.device).toBe('reference@1.0');
  expect(pointer['reference-value']).toBe(editId);
  expect(Number(pointer.timestamp)).toBeGreaterThan(100);
  // A write response precedes readback and the success callback. Wait for the
  // user-visible acknowledgement before navigating away from that callback.
  const success = page.getByRole('dialog');
  await expect(success.getByRole('heading', { name: 'Success', exact: true })).toBeVisible({ timeout: 20000 });
  await success.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(page).not.toHaveURL(/#\/\$\/livestream/);
  // Every ID of the upload shows the reference's head.
  for (const id of [reference, editId, item]) {
    await page.goto(`${manifest}/#/$/id/${id}`);
    await expect(page.getByText(`Edited ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  }
  await page.reload();
  await expect(page.getByText(`Edited ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Description to clear', { exact: true })).toHaveCount(0);
  const original = await page.request.get(`${origin}/~cache@1.0/read?read=${item}`, {
    headers: { accept: 'application/json', 'accept-bundle': 'true' },
  });
  expect((await original.json()).title).toBe(`Original ${suffix}`);
});
