import { expect, test } from '@playwright/test';
import { ArweaveSigner, createData } from 'warp-arbundles';
import { generateWallet, walletAddress } from '../../../build/arweave-manifest.mjs';

const manifest = String(process.env.HYPERBEAM_MANIFEST_URL || '').replace(/\/+$/, '');
let root = manifest ? `${manifest}/#` : String(process.env.HYPERBEAM_PATH_URL || '').replace(/\/+$/, '');
const staticPage = process.env.HYPERBEAM_STATIC_URL?.replace(/\/+$/, '');
if (staticPage) {
  const node = new URL(manifest).origin;
  expect(new URL(staticPage).origin).not.toBe(node);
  root = `${staticPage}/?hb-node=${node}&lang=en#`;
}

test.skip(!root, 'Set HYPERBEAM_MANIFEST_URL or HYPERBEAM_PATH_URL to an isolated frontend.');

test('a Short keeps its video and view on reload', async ({ page }) => {
  const url = `${root}/$/id/A9uCZk1TyAnp3CNXt9peFmy_3raOCqnDYWZEP3bPwm4`;
  await page.goto(url);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator('.shorts__viewer')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Does adding helium reduce a balloon’s mass?', { exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(`${url}?view=shorts`);
  }
});

test('a regular video drops a stale Shorts view', async ({ page }) => {
  const url = `${root}/$/id/VNs6x3psGOMx1lC5COXgG1jFbj58UAtWs6RPn2EobGk`;
  await page.goto(`${url}?view=shorts`);
  await expect(page.getByText(/FIDE Chess World Championship 2026 \|\| GAME 8/).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page).toHaveURL(url);
});

test('opening mobile search clears its parameters on the current channel', async ({ page }) => {
  const url = `${root}/@veritasium:f`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await page.locator('header .wunderbar__mobile-search').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page).toHaveURL(url);
});

test('cancelling playlist editing returns to the same playlist', async ({ page }) => {
  const title = `playlist-${Date.now()}`;
  if (staticPage) {
    // The Gateway Wallet requires the node's own origin.
    const key = generateWallet();
    const signer = new ArweaveSigner(key);
    await page.exposeFunction('signItem', async (data, tags) => {
      const item = createData(Uint8Array.from(data), signer, { tags });
      await item.sign(signer);
      return Array.from(item.getRaw());
    });
    await page.addInitScript((address) => {
      const wallet = window as any;
      wallet.arweaveWallet = {
        connect: async () => {},
        getActiveAddress: async () => address,
        signDataItem: async ({ data, tags }) => Uint8Array.from(await wallet.signItem(Array.from(data), tags)),
      };
    }, walletAddress(key));
  }
  await page.goto(`${root}/$/signup`);
  if (staticPage) await page.locator('#signing_wallet').selectOption('wander');
  await page.locator('input[name="hyperbeam_name"]').fill(title);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('#basic-button')).toBeVisible({ timeout: 20_000 });
  await page.goto(`${root}/$/playlists`);
  await page
    .getByRole('button', { name: /^(New Playlist|Create a Playlist)$/ })
    .first()
    .click();
  await page.locator('input[name="new_collection"]').fill(title);
  await page.locator('label[for="new_collection_public"]').click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByText(title, { exact: true }).first().click();
  await page.locator('.collection-header__actions .menu__button').click();
  const url = page.url();
  expect(url).toContain(`${root}/$/playlist/`);
  await page.getByText('Edit', { exact: true }).click();
  await expect(page).toHaveURL(`${url}?view=edit`);
  await page.locator('header').getByText('Cancel', { exact: true }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
});
