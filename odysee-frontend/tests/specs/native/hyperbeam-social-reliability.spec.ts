import { writeFixture, writeUploadFixture } from './stock-writes';
import { expect, test, waitForWrite } from './test';

const manifestUrl = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');

test.describe('native manifest social reliability', () => {
  test.skip(!manifestUrl, 'Set HYPERBEAM_MANIFEST_URL to a node-served manifest URL.');

  test('signup, video reaction toggle, comment lifecycle, and refresh stay usable', async ({ page }) => {
    const suffix = Date.now().toString(36);
    const profileName = `ui-reliability-${suffix}`;
    const uploadName = `ui-reliability-video-${suffix}`;
    const commentText = `UI reliability comment ${suffix}`;
    const legacyChannelId = 'fb364ef587872515f545a5b4b3182b58073f230f';

    // Product actions must not depend on optional decorative browser APIs.
    await page.addInitScript(() => {
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value: undefined,
      });
    });

    await page.goto(`${manifestUrl}/#/$/signup`);
    await page.locator('input[name="hyperbeam_name"]').fill(profileName);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).not.toHaveURL(/#\/\$\/signup/, { timeout: 20_000 });

    const identityCookieNames = (await page.context().cookies())
      .map((cookie) => cookie.name)
      .filter((name) => name.startsWith('secret-'));
    expect(identityCookieNames, 'one signup must leave exactly one node identity cookie').toHaveLength(1);

    const origin = new URL(manifestUrl).origin;
    const dataId = await writeFixture(page.request, origin, Buffer.alloc(256));
    const { reference: recordId } = await writeUploadFixture(
      page.request,
      origin,
      { name: uploadName, filename: `${uploadName}.mp4`, media_type: 'video/mp4', size: 256 },
      { title: 'Native UI reliability video', description: 'Created by the manifest reliability regression.' },
      dataId
    );
    await page.goto(`${manifestUrl}/#/$/id/${recordId}`);
    await expect(page.getByText('Native UI reliability video', { exact: true })).toBeVisible({ timeout: 20_000 });

    const likeButton = page.locator('.button-like').first();
    await expect(likeButton).toBeVisible();
    await likeButton.click();
    await expect(likeButton).toHaveClass(/button--fire/, { timeout: 20_000 });
    await expect(likeButton).toBeEnabled({ timeout: 20_000 });

    await likeButton.click();
    await expect(likeButton).not.toHaveClass(/button--fire/, { timeout: 20_000 });
    await expect(likeButton).toBeEnabled({ timeout: 20_000 });

    await likeButton.click();
    await expect(likeButton).toHaveClass(/button--fire/, { timeout: 20_000 });
    await expect(likeButton).toBeEnabled({ timeout: 20_000 });

    const commentInput = page.locator('textarea#create__comment').first();
    await expect(commentInput).toBeVisible({ timeout: 20_000 });
    await commentInput.fill(commentText);
    // A comment is its item and a reference@1.0 init naming it; the init is its ID.
    const commentWritePromise = waitForWrite(page, (tags) => tags.schema === 'odysee-comment@1.0');
    const commentInitPromise = waitForWrite(
      page,
      (tags) => tags.device === 'reference@1.0' && !tags['reference-type'] && !tags['reference-id']
    );
    await page
      .locator('form.comment-create')
      .getByRole('button', { name: /^Comment$/ })
      .click();
    const { id: commentItem } = await commentWritePromise;
    const { id: commentId, tags: init } = await commentInitPromise;
    expect(init['reference-value']).toBe(commentItem);
    expect(commentId).toMatch(/^[0-9A-Za-z_-]{43}$/);
    await expect(page.getByText(commentText, { exact: true })).toBeVisible({ timeout: 20_000 });

    const indexedCommentIds = await page.evaluate(
      async ({ target }) => {
        const response = await fetch('/~query@1.0/only', {
          method: 'POST',
          credentials: 'include',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({
            schema: 'odysee-comment@1.0',
            type: 'comment',
            'claim-id': target,
            only: ['schema', 'type', 'claim-id'],
            return: 'paths',
            'cache-control': ['no-store', 'no-cache'],
          }),
        });
        const result = await response.json();
        return Object.entries(result)
          .filter(([key]) => /^\d+$/.test(key))
          .map(([, value]) => String(value).replace(/^\/+/, ''));
      },
      { target: recordId }
    );
    expect(indexedCommentIds).toContain(commentItem);

    await page.reload();
    await expect(page.getByText('Native UI reliability video', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.button-like').first()).toHaveClass(/button--fire/, { timeout: 20_000 });
    await expect(page.getByText(commentText, { exact: true })).toBeVisible({ timeout: 20_000 });

    const comment = page.locator(`li.comment[id="${commentId}"]`);
    await comment.locator('.comment__menu .menu__button').click();
    await page.getByRole('menuitem', { name: 'Remove', exact: true }).click();
    // A delete is a set to a tombstone.
    const deleteWritePromise = waitForWrite(
      page,
      (tags) => tags.state === 'deleted' && !tags.device && tags['reference-id'] === commentId
    );
    await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
    await deleteWritePromise;
    await expect(page.getByText(commentText, { exact: true })).not.toBeVisible({ timeout: 20_000 });

    await page.reload();
    await expect(page.getByText('Native UI reliability video', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(commentText, { exact: true })).not.toBeVisible({ timeout: 20_000 });

    await page.goto(`${manifestUrl}/#/@veritasium:${legacyChannelId}`);
    const channel = page.locator('.channel__quick-actions');
    const followButton = channel.getByTitle('Follow this channel', { exact: true });
    await expect(followButton).toBeVisible({ timeout: 30_000 });
    const followWritePromise = waitForWrite(
      page,
      (tags) => tags.schema === 'odysee-subscription@1.0' && tags['channel-ref'] === `lbry:${legacyChannelId}`
    );
    await followButton.click();
    await followWritePromise;
    await expect(channel.getByTitle('Unfollow this channel', { exact: true })).toBeVisible({ timeout: 20_000 });
  });
});
