import { writeChannelFixture, writeCommentFixture, writeFixture, writeUploadFixture } from './stock-writes';
import { expect, test, waitForWrite } from './test';
import { localManifestAssets } from './local-manifest-assets';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');

test('creator hides and restores foreign roots and replies without deleting immutable history', async ({
  page,
  browser,
}) => {
  test.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to a disposable manifest.');
  test.setTimeout(180_000);
  const origin = new URL(manifest).origin;
  const stamp = Date.now();
  const name = `hide-owner-${stamp}`;
  await localManifestAssets(page.context(), manifest);
  await page.goto(`${manifest}/#/$/signup`);
  await page.locator('input[name="hyperbeam_name"]').fill(name);
  const signup = waitForWrite(page, (tags) => tags.device === 'reference@1.0');
  await page.getByRole('button', { name: 'Create account' }).click();
  const profile = (await signup).id;
  await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20000 });
  const write = (request, data) => writeFixture(request, origin, data);
  const bytes = await write(page.request, { body: 'non-playable moderation fixture' });
  const { reference: video } = await writeUploadFixture(
    page.request,
    origin,
    { name: `hide-video-${stamp}`, media_type: 'video/mp4', channel_id: profile, channel_name: name },
    { title: `Hide video ${stamp}` },
    bytes
  );
  const foreign = await browser.newContext();
  const guest = await browser.newContext();
  await localManifestAssets(guest, manifest);
  try {
    const { reference: foreignProfile } = await writeChannelFixture(foreign.request, origin, `hide-author-${stamp}`);
    const makeComment = (body: string, parent?: string) =>
      writeCommentFixture(foreign.request, origin, { target: video, parent_id: parent, author: foreignProfile, body });
    const rootText = `Foreign root ${stamp}`;
    const replyText = `Foreign reply ${stamp}`;
    const { reference: rootRef, item: root } = await makeComment(rootText);
    await makeComment(replyText, rootRef);
    const url = `${manifest}/#/$/id/${video}`;
    await page.goto(url);
    const rootRow = page
      .locator('li.comment')
      .filter({ has: page.getByText(rootText, { exact: true }) })
      .first();
    await expect(rootRow).toBeVisible({ timeout: 30000 });
    await rootRow.locator('.comment__menu .menu__button').first().click();
    await expect(page.getByRole('menuitem', { name: 'Add as moderator', exact: true })).toHaveCount(0);
    const visibilityWrite = (action: string) =>
      waitForWrite(
        page,
        (tags) => tags.control === 'visibility' && tags.action === action && tags['comment-id'] === rootRef
      );
    const hidden = visibilityWrite('hidden');
    await page.getByRole('menuitem', { name: 'Hide comment', exact: true }).click();
    await hidden;
    await expect(page.getByText(rootText, { exact: true })).toHaveCount(0, { timeout: 20000 });
    await page.reload();
    await page.getByRole('button', { name: 'Hidden comments', exact: true }).click();
    const review = page.getByRole('region', { name: 'Hidden comments', exact: true });
    await expect(review.getByText(rootText, { exact: true })).toBeVisible({ timeout: 30000 });
    const visitor = await guest.newPage();
    await visitor.goto(url);
    await expect(visitor.getByText(`Hide video ${stamp}`, { exact: true }).first()).toBeVisible({ timeout: 30000 });
    await expect(visitor.getByRole('button', { name: 'Hidden comments', exact: true })).toHaveCount(0);
    await expect(visitor.getByText(rootText, { exact: true })).toHaveCount(0);
    await expect(visitor.getByText(replyText, { exact: true })).toHaveCount(0);
    expect(
      (
        await guest.request.get(`${origin}/${root}?accept-bundle=true`, { headers: { accept: 'application/json' } })
      ).ok()
    ).toBe(true);
    const restored = visibilityWrite('visible');
    await review.getByRole('button', { name: 'Unhide comment', exact: true }).click();
    await restored;
    await expect(review.getByText('No hidden comments.', { exact: true })).toBeVisible({ timeout: 30000 });
    await page.reload();
    await expect(page.getByText(rootText, { exact: true })).toBeVisible({ timeout: 30000 });
    await visitor.reload();
    await expect(visitor.getByText(rootText, { exact: true })).toBeVisible({ timeout: 30000 });
  } finally {
    await foreign.close();
    await guest.close();
  }
});
