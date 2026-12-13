import { NATIVE_WRITE_PATH } from '../../../ui/util/nativeWrite.mjs';
import { nativeWriteId } from '../../../ui/util/nativeMessageVerification';
import { writeFixture } from './stock-writes';
import { expect, test } from '@playwright/test';
import { localManifestAssets } from './local-manifest-assets';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
test('native upload edit clears metadata, refreshes, and preserves exact history', async ({ page }) => {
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
  const rootId = await writeFixture(page.request, origin, {
    schema: 'odysee-upload@1.0',
    type: 'upload',
    name: `edit-${suffix}`,
    title: `Original ${suffix}`,
    description: 'Description to clear',
    tags: ['revision-regression'],
    languages: ['fr'],
    'data-id': dataId,
    'streaming-url': `/${dataId}`,
    'content-type': 'video/mp4',
    timestamp: 100,
  });
  await page.goto(`${manifest}/#/$/id/${rootId}`);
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
  const response = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === NATIVE_WRITE_PATH &&
      (response.request().postData() || '').includes('revision-of')
  );
  await page.locator('.publish-wizard__footer').getByRole('button', { name: 'Update', exact: true }).click();
  const saved = await response;
  expect(saved.ok()).toBe(true);
  const revision = saved.request().postDataJSON().payload;
  expect(revision.description).toBe('');
  expect(revision.tags).toContain('revision-regression');
  expect(revision.languages).toContain('fr');
  const revisionId = nativeWriteId(await saved.json());
  // A write response precedes readback and the success callback. Wait for the
  // user-visible acknowledgement before navigating away from that callback.
  const success = page.getByRole('dialog');
  await expect(success.getByRole('heading', { name: 'Success', exact: true })).toBeVisible({ timeout: 20000 });
  await success.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(page).not.toHaveURL(/#\/\$\/livestream/);
  await page.goto(`${manifest}/#/$/id/${revisionId}`);
  await expect(page.getByText(`Edited ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await page.reload();
  await expect(page.getByText(`Edited ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Description to clear', { exact: true })).toHaveCount(0);
  await page.goto(`${manifest}/#/$/id/${rootId}`);
  await expect(page.getByText(`Original ${suffix}`, { exact: true }).first()).toBeVisible({ timeout: 20000 });
});
