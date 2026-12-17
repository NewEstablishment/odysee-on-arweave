// Run through candidate.mjs --upload-search to reuse the local signup, video upload and verified readbacks.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';

export async function checkUploadSearch({
  step,
  attempt,
  page,
  viewer,
  home,
  origin,
  goto,
  stored,
  screenshot,
  account,
  upload,
}) {
  const title = upload.data.title;
  const card = 'main .claim-preview__wrapper[data-hyperbeam-claim-id="' + upload.id + '"]';
  const channel = '@' + account.data.name + ':' + account.id + '?view=content';
  const release = Number(upload.data['release-time']);
  // A signed-out viewer sees public search results without the owner's upload list or visibility exceptions.
  await viewer.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );

  async function observe(route, evidence, expected) {
    const text = route !== channel;
    // Channel lists stop at the end of the previous minute. Wait until the root is in range.
    if (!text) await delay(Math.max(0, (Math.floor(release / 60) + 1) * 60000 - Date.now()));
    await viewer.goto('about:blank');
    const [response] = await Promise.all([
      viewer.waitForResponse((r) => {
        if (r.url() !== origin + '/~search-index@1.0/query') return false;
        const body = r.request().postDataJSON();
        return text
          ? body.q === title && !body.mode
          : body.limit === 24 && JSON.parse(body.where || '{}')['channel-id'] === account.id;
      }),
      viewer.goto(home + '#/' + route, { waitUntil: 'domcontentloaded' }),
    ]);
    const body = response.request().postDataJSON();
    const result = { body, status: response.status() };
    evidence[text ? 'search' : 'channel'] = result;
    assert.equal(result.status, 200);
    const reply = await response.json();
    result.ids = (reply.body ?? reply).ids;
    const not = JSON.parse(body.not);
    assert.equal(not.nsfw, '1');
    assert(not.tags.includes('mature'));
    if (text) {
      assert.deepEqual(not.media, ['text', 'image', 'application']);
      assert.deepEqual(not.stream_type, ['image', 'document']);
    } else {
      assert.equal(body.sort, 'newest');
      assert(body.until >= release);
    }
    assert.deepEqual(result.ids, expected ? [expected] : []);
    const tile = viewer.locator(card);
    if (expected) {
      await tile.getByText(title, { exact: true }).waitFor();
      assert.equal(await tile.getAttribute('data-hyperbeam-immutable-id'), expected);
    } else {
      await viewer.locator('main .empty', { hasText: text ? 'No results' : 'No Content Found' }).waitFor();
    }
    result.tiles = await tile.count();
    assert.equal(result.tiles, expected ? 1 : 0);
  }

  async function revise(phase) {
    await page.goto('about:blank');
    await goto('$/uploads');
    const tile = page.locator(card);
    await tile.hover();
    await tile.locator('.claim__menu-button').first().click();
    const remove = phase === 'deleted';
    await page.getByRole('menuitem', { name: remove ? 'Delete' : 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    if (remove) {
      await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    } else {
      await expect(page.locator('input[name="content_title"]')).toHaveValue(title);
      const selected = page.locator('.publish-tags-picker__selected').getByText('mature', { exact: true });
      if (phase === 'mature') {
        const input = page.locator('input[name="tag_search"]');
        await input.fill('mature');
        await input.press('Enter');
        await selected.waitFor();
      } else {
        await selected.click();
        await selected.waitFor({ state: 'hidden' });
      }
      const footer = page.locator('.publish-wizard__footer');
      const next = footer.getByRole('button', { name: 'Next', exact: true });
      await next.click();
      await next.click();
      await footer.getByRole('button', { name: 'Update', exact: true }).click();
      await dialog.getByRole('heading', { name: 'Success', exact: true }).waitFor();
    }
    return stored('odysee-upload@1.0');
  }

  let previousId;
  for (const phase of ['created', 'mature', 'cleared', 'deleted']) {
    await step('upload-' + phase, async (evidence) => {
      const { id, data } = phase === 'created' ? upload : await revise(phase);
      evidence.id = id;
      evidence.media = data.media;
      evidence.nsfw = data.nsfw;
      evidence.tags = data.tags;
      if (phase !== 'created') {
        assert.equal(data['revision-of'], upload.id);
        assert.equal(data['previous-version'], previousId);
        assert.equal(data.operation, phase === 'deleted' ? 'delete' : 'edit');
      }
      previousId = id;
      assert.equal(data.media, phase === 'created' ? 'video' : undefined);
      assert.equal(data.nsfw, phase === 'deleted' ? undefined : phase === 'mature' ? 1 : 0);
      if (phase !== 'deleted') assert.deepEqual(data.tags, phase === 'mature' ? ['mature'] : []);
      const expected = phase === 'created' || phase === 'cleared' ? id : null;
      await attempt('search', () => observe('$/search?q=' + encodeURIComponent(title), evidence, expected));
      await screenshot('upload-' + phase + '-search', viewer);
      await attempt('channel', () => observe(channel, evidence, expected));
      await screenshot('upload-' + phase + '-channel', viewer);
    });
  }
}
