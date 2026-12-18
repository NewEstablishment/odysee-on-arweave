import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createData, DataItem } from 'warp-arbundles';
import { writeMessage } from '../../scripts/stock-writes.mjs';
import { eciesUnwrap, testWallet } from '../../scripts/test-wallet.mjs';
import { legacyProfileReferenceKeys } from '../../../ui/util/legacyChannels';
import { nativeChannelItem } from '../../../ui/util/nativeChannels';
import { referenceInitMessage } from '../../../ui/util/nativeReferences';
import { STORE_ITEM_PATH } from '../../../ui/util/nativeWrite.mjs';

// The legacy migration in the page, end to end: a legacy session (the
// `auth_token` cookie) against the stand-in (`tests/scripts/legacy-standin.mjs
// serve`), claims on a local node (`scripts/legacy-node.sh`), and a wallet
// that holds real keys in this process, injected as `window.permawebConnect`.
// The page is the dev server, built with the stand-in as `LBRY_API_URL` and
// `LBRY_WEB_API`; set LEGACY_STANDIN_FIXTURE and LEGACY_STANDIN_URL.

type Claim = {
  name: string;
  title: string;
  thumbnail?: string;
  claim_id: string;
  public_key: string;
  private_key: string;
};
type Fixture = { token: string; password: string; claims: Array<Claim> };

const fixturePath = process.env.LEGACY_STANDIN_FIXTURE;
const standin = process.env.LEGACY_STANDIN_URL;
const fixture: Fixture | null = fixturePath ? JSON.parse(readFileSync(fixturePath, 'utf8')) : null;

const address = (compressed: Uint8Array) => createHash('sha256').update(compressed).digest('base64url');

// A wallet of secp256k1 keys: `importKey` adds one and makes it active, as
// PermawebOS does after the user approves; `signDataItem` signs type 3;
// `dispatch` counts the bundles it would send and sends none; `decrypt` opens
// what the page sealed to the active key.
class TestWallet {
  keys = new Map<string, Uint8Array>();
  active = '';
  imports: Array<{ address: string; name?: string }> = [];
  dispatched = 0;
  canImport: boolean;

  constructor(canImport = true) {
    this.canImport = canImport;
  }

  async install(context: BrowserContext) {
    await context.exposeBinding('__testWallet', (_source, method: string, args: Array<any>) =>
      (this as any)[method](...args)
    );
    await context.addInitScript((canImport: boolean) => {
      const call =
        (method: string) =>
        (...args: Array<any>) =>
          (window as any).__testWallet(method, args);
      (window as any).permawebConnect = {
        connect: call('connect'),
        disconnect: call('disconnect'),
        getActiveAddress: call('getActiveAddress'),
        getActivePublicKey: call('getActivePublicKey'),
        getPermissions: async () => ['ACCESS_ADDRESS', 'SIGN_TRANSACTION'],
        ...(canImport && { importKey: call('importKey') }),
        dispatch: async () => (window as any).__testWallet('dispatch', []),
        decrypt: async (data: Uint8Array, options: { name: string; label: Uint8Array }) =>
          new Uint8Array(
            await (window as any).__testWallet('decrypt', [
              Array.from(data),
              { ...options, label: Array.from(options.label) },
            ])
          ),
        signDataItem: async (item: any) =>
          new Uint8Array(
            await (window as any).__testWallet('signDataItem', [{ ...item, data: Array.from(item.data || []) }])
          ),
      };
    }, this.canImport);
  }

  connect() {}
  disconnect() {}

  dispatch() {
    this.dispatched += 1;
    return { id: 'x'.repeat(43), type: 'BUNDLED' };
  }

  async decrypt(data: Array<number>, { name, label }: { name: string; label: Array<number> }) {
    expect(name).toBe('ECIES-secp256k1');
    return Array.from(await eciesUnwrap(this.keys.get(this.active), Buffer.from(data), label));
  }

  getActiveAddress() {
    if (!this.active) throw new Error('No account');
    return this.active;
  }

  getActivePublicKey() {
    return Buffer.from(secp256k1.getPublicKey(this.keys.get(this.active), false)).toString('base64url');
  }

  importKey(key: string, options?: { name?: string }) {
    expect(typeof key === 'string' && /^0x[0-9a-f]{64}$/.test(key), 'a channel key as 0x hex').toBe(true);
    const privateKey = Uint8Array.from(Buffer.from(key.slice(2), 'hex'));
    const account = address(secp256k1.getPublicKey(privateKey, true));
    this.keys.set(account, privateKey);
    this.active = account;
    this.imports.push({ address: account, name: options?.name });
    return { address: account };
  }

  async signDataItem({ data, tags }: { data: Array<number>; tags: Array<{ name: string; value: string }> }) {
    const key = this.keys.get(this.active);
    const signer = {
      publicKey: Buffer.from(secp256k1.getPublicKey(key, false)),
      signatureType: 3,
      signatureLength: 65,
      ownerLength: 65,
      sign(message: Uint8Array) {
        const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${message.length}`);
        const digest = keccak_256(new Uint8Array([...prefix, ...message]));
        const signature = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
        return Uint8Array.of(...signature.subarray(1), signature[0] + 27);
      },
    };
    const item = createData(Uint8Array.from(data), signer as any, { tags });
    await item.sign(signer as any);
    return Array.from(item.getRaw());
  }
}

// Every request the page makes to the stand-in or an Odysee host. None may
// carry the session token in its URL.
function watchRequests(page: Page) {
  const legacy: Array<string> = [];
  const standinOrigin = new URL(standin).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    expect(request.url(), 'the token is never in a URL').not.toContain(fixture.token);
    if (url.origin === standinOrigin || /(^|\.)odysee\.(com|tv)$|(^|\.)lbry\.(com|tv|io)$/.test(url.hostname)) {
      legacy.push(`${request.method()} ${url.origin}${url.pathname}${url.search}`);
    }
  });
  return legacy;
}

// The items the page stores on the node, with their tags and signer's key.
const isStore = (request: Request) =>
  request.method() === 'POST' && new URL(request.url()).pathname.startsWith(STORE_ITEM_PATH);
const tagsOf = (item: DataItem) => Object.fromEntries(item.tags.map(({ name, value }) => [name.toLowerCase(), value]));

function watchStored(page: Page) {
  const stored: Array<Buffer> = [];
  page.on('request', (request) => isStore(request) && stored.push(request.postDataBuffer()));
  return () =>
    Promise.all(
      stored.map(async (raw) => {
        const item = new DataItem(raw);
        return { id: await item.id, owner: Buffer.from(item.rawOwner), tags: tagsOf(item) };
      })
    );
}

// The node's reply to the page's store of an item whose tags match.
function whenStored(page: Page, match: (tags: Record<string, string>) => boolean) {
  return page.waitForResponse(
    (response) => isStore(response.request()) && match(tagsOf(new DataItem(response.request().postDataBuffer()))),
    { timeout: 30_000 }
  );
}

// An image the page shows, decoded.
async function expectLoaded(image: Locator) {
  await expect(image).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
    .toBeGreaterThan(0);
}

const IMAGE = 'ui/component/channelThumbnail/gerbil.png';

// The page has rendered; the prompt, when there is one, loads with it.
async function settled(page: Page) {
  await expect(page.locator('.main-wrapper')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2000);
}

// A module of the page, as the dev server serves it.
function inPage<T>(page: Page, body: string): Promise<T> {
  return page.evaluate(`(async () => { ${body} })()`) as Promise<T>;
}

async function startSession(context: BrowserContext, baseURL: string) {
  await context.addCookies([{ name: 'auth_token', value: fixture.token, url: baseURL }]);
}

const dialog = (page: Page) => page.getByRole('dialog');
const claimNamed = (name: string) => fixture.claims.find((claim) => claim.name === name);

test.describe('legacy account migration', () => {
  test.skip(!fixture || !standin, 'Set LEGACY_STANDIN_FIXTURE and LEGACY_STANDIN_URL (see odysee-frontend/AGENTS.md).');

  test('moves every channel key into the wallet and signs in as the chosen channel', async ({
    context,
    page,
    baseURL,
  }, testInfo) => {
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
    test.setTimeout(180_000);
    const wallet = new TestWallet();
    await wallet.install(context);
    await startSession(context, baseURL);
    const outside = watchRequests(page);
    // A legacy claim names its thumbnail on its image host, which the page
    // reads directly, as for any legacy channel. This one serves a test image.
    await context.route('https://spee.ch/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: readFileSync(IMAGE) })
    );

    await page.goto('/');
    await expect(dialog(page)).toContainText('Move your Odysee account to your own wallet');
    await dialog(page).getByRole('button', { name: 'Move my account' }).click();

    // The wallet has a password: empty and saved fail, so the page asks.
    await expect(dialog(page)).toContainText('locked with a password');
    await dialog(page).getByLabel('Wallet password').fill('not it');
    await dialog(page).getByRole('button', { name: 'Open wallet' }).click();
    await dialog(page).getByLabel('This password does not open your Odysee wallet.').fill(fixture.password);
    await dialog(page).getByRole('button', { name: 'Open wallet' }).click();

    // All three channels: two derived from the account key, one certificate.
    for (const claim of fixture.claims) await expect(dialog(page).getByText(claim.name, { exact: true })).toBeVisible();
    const chosen = claimNamed('@legacy-second');
    await dialog(page).getByText(chosen.name, { exact: true }).click();
    await shot('1-choose');
    await dialog(page).getByRole('button', { name: 'Move to my wallet' }).click();
    await expect(dialog(page)).toContainText(`You are signed in as ${chosen.name} with your own wallet.`, {
      timeout: 30_000,
    });
    await shot('2-moved');

    // One import per channel, the sign-in channel last, each the claim's key.
    const expected = fixture.claims.map((claim) => address(Buffer.from(claim.public_key, 'hex')));
    expect(wallet.imports.map((entry) => entry.address).sort()).toEqual([...expected].sort());
    expect(wallet.imports.at(-1)).toEqual({
      address: address(Buffer.from(chosen.public_key, 'hex')),
      name: chosen.name,
    });
    for (const claim of fixture.claims) {
      expect(Buffer.from(wallet.keys.get(address(Buffer.from(claim.public_key, 'hex')))).toString('hex')).toBe(
        claim.private_key
      );
    }
    const account = await page.evaluate(() => JSON.parse(localStorage.getItem('hyperbeam-account')));
    expect(account).toEqual({
      id: chosen.claim_id,
      name: chosen.name,
      wallet: { provider: 'permaweb', address: address(Buffer.from(chosen.public_key, 'hex')) },
    });

    // The recovery kit is made in the page.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog(page)
        .getByRole('button', { name: `Download recovery kit for ${chosen.name}` })
        .click(),
    ]);
    expect(download.suggestedFilename()).toBe('odysee-recovery-kit-legacy-second.txt');
    const kit = readFileSync(await download.path(), 'utf8');
    expect(kit).toContain(`0x${chosen.private_key}`);
    expect(kit).toContain(chosen.claim_id);
    expect(JSON.parse(kit.trim().split('\n').at(-1))).toMatchObject({ kty: 'EC', crv: 'secp256k1' });

    // After the reload the page is signed in as the channel, with no prompt.
    await dialog(page).getByRole('button', { name: 'Continue' }).click();
    await page.waitForLoadState('load');
    await settled(page);
    await expect(dialog(page)).toHaveCount(0);
    await shot('3-signed-in');
    const signedIn = await inPage<Array<[string, string]>>(
      page,
      `const { fetchHyperbeamChannelListMine } = await import('/ui/util/hyperbeam.ts');
       return (await fetchHyperbeamChannelListMine()).items.map((item) => [item.claim_id, item.name]);`
    );
    expect(signedIn).toEqual([[chosen.claim_id, chosen.name]]);
    // The header avatar is the thumbnail in the channel's claim.
    const avatar = page.locator('.header__navigationItem--profilePic img');
    await expect(avatar).toHaveAttribute('src', chosen.thumbnail);
    await expectLoaded(avatar);

    // The channel edits its profile: a new profile item and the reference
    // that pins it to the claim, both signed by the channel's key. The edit
    // stays on the node, so each run takes a new fixture.
    const channel = `/${chosen.name}:${chosen.claim_id}`;
    const displayName = page.locator('input[name="profile_display_name"]');
    const bio = page.getByRole('combobox', { name: 'Bio', exact: true });
    const stored = watchStored(page);
    await page.goto(`${channel}?view=edit`);
    await expect(displayName).toHaveValue(chosen.title, { timeout: 30_000 });
    await displayName.fill('Edited legacy title');
    await bio.fill('Edited legacy bio');
    await page.locator('#profile_avatar_id').setInputFiles(IMAGE);
    await expectLoaded(page.getByRole('img', { name: 'Avatar preview' }));
    await page.getByRole('button', { name: 'Save profile', exact: true }).click();
    await expect(page).not.toHaveURL(/view=edit/, { timeout: 30_000 });
    await shot('4-edited');
    const written = await stored();
    const image = written.find(({ tags }) => tags['content-type'] === 'image/png');
    const profile = written.find(({ tags }) => tags.type === 'channel');
    const reference = written.find(({ tags }) => tags.device === 'reference@1.0');
    expect(profile.tags).toMatchObject({
      name: chosen.name,
      title: 'Edited legacy title',
      description: 'Edited legacy bio',
      'avatar-id': image.id,
    });
    expect(reference.tags).toMatchObject({
      ...legacyProfileReferenceKeys(chosen.claim_id),
      'reference-value': profile.id,
    });
    const channelKey = Buffer.from(secp256k1.getPublicKey(Buffer.from(chosen.private_key, 'hex'), false));
    for (const { owner } of [image, profile, reference]) expect(owner.equals(channelKey)).toBe(true);
    expect(wallet.dispatched).toBeGreaterThan(0);

    // After a reload the channel page, the header and the editor show it.
    await page.goto(channel);
    await page.reload();
    await settled(page);
    await expect(page.getByText('Edited legacy title', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(avatar).toHaveAttribute('src', new RegExp(`${image.id}$`));
    await expectLoaded(avatar);
    await shot('5-reloaded');

    // A comment the channel signs shows its author with the edit.
    const text = 'A comment from the legacy channel';
    await page.locator('textarea#create__comment').first().fill(text);
    // A comment is its item and a reference@1.0 init naming it, stored in turn.
    const commented = whenStored(page, (tags) => tags.device === 'reference@1.0' && !tags['reference-type']);
    await page
      .locator('form.comment-create')
      .getByRole('button', { name: /^Comment$/ })
      .click();
    expect((await commented).ok()).toBe(true);
    await page.reload();
    await settled(page);
    const author = page.locator('li.comment', { hasText: text }).locator('.comment__author-thumbnail img');
    await expect(author).toHaveAttribute('src', new RegExp(`${image.id}$`), { timeout: 30_000 });
    await expectLoaded(author);
    await page.goto(`${channel}?view=edit`);
    await expect(displayName).toHaveValue('Edited legacy title', { timeout: 30_000 });
    await expect(bio).toHaveValue('Edited legacy bio');
    await expectLoaded(page.getByRole('img', { name: 'Avatar preview' }));

    // A newer profile that another key pins to the claim is not the channel's.
    const node = await inPage<string>(
      page,
      `return (await import('/ui/util/hyperbeamNode.ts')).hyperbeamNodeOrigin();`
    );
    const intruder = testWallet('secp256k1');
    const metadata = { title: 'Takeover', description: '', avatar_id: '', banner_id: '' };
    const { id: forged } = await writeMessage(node, nativeChannelItem(chosen.name, metadata), intruder);
    const keys = legacyProfileReferenceKeys(chosen.claim_id);
    await writeMessage(node, referenceInitMessage(forged, Date.now() + 60_000, keys), intruder);
    await page.goto(channel);
    await settled(page);
    await expect(page.getByText('Edited legacy title', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Takeover')).toHaveCount(0);
    await expect(avatar).toHaveAttribute('src', new RegExp(`${image.id}$`));

    // The two migration calls are the only legacy requests.
    expect([...new Set(outside)].sort()).toEqual([
      `POST ${standin}/api/v1/proxy?m=channel_list`,
      `POST ${standin}/sync/get`,
    ]);

    // Again, after signing out: nothing is imported twice.
    await page.evaluate(() => {
      localStorage.removeItem('hyperbeam-account');
      const state = JSON.parse(localStorage.getItem('legacy-migration'));
      localStorage.setItem('legacy-migration', JSON.stringify({ ...state, done: false }));
    });
    await page.reload();
    await dialog(page).getByRole('button', { name: 'Move my account' }).click();
    await dialog(page).getByLabel('Wallet password').fill(fixture.password);
    await dialog(page).getByRole('button', { name: 'Open wallet' }).click();
    await dialog(page).getByText(chosen.name, { exact: true }).click();
    await dialog(page).getByRole('button', { name: 'Move to my wallet' }).click();
    await expect(dialog(page)).toContainText(`You are signed in as ${chosen.name}`, { timeout: 30_000 });
    expect(wallet.imports).toHaveLength(fixture.claims.length);
  });

  test('puts the prompt off for a week', async ({ context, page, baseURL }) => {
    await new TestWallet().install(context);
    await startSession(context, baseURL);
    const outside = watchRequests(page);
    await page.goto('/');
    await dialog(page).getByRole('button', { name: 'Not now' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await page.reload();
    await settled(page);
    await expect(dialog(page)).toHaveCount(0);
    const { snoozedUntil } = await page.evaluate(() => JSON.parse(localStorage.getItem('legacy-migration')));
    expect(snoozedUntil - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(outside).toEqual([]);
  });

  test('imports through the embedded web wallet when the extension cannot import keys', async ({
    context,
    page,
    baseURL,
  }) => {
    const wallet = new TestWallet(false);
    await wallet.install(context);
    await startSession(context, baseURL);
    await page.goto('/');
    await dialog(page).getByRole('button', { name: 'Move my account' }).click();
    await dialog(page).getByLabel('Wallet password').fill(fixture.password);
    await dialog(page).getByRole('button', { name: 'Open wallet' }).click();
    await expect(dialog(page)).toContainText('Your wallet will ask you to approve each of these keys.');
    expect(wallet.imports).toEqual([]);
  });

  test('offers only the recovery kits when no wallet can import keys', async ({ context, page, baseURL }) => {
    const wallet = new TestWallet(false);
    await wallet.install(context);
    await startSession(context, baseURL);
    // No web wallet either: its client does not load.
    await page.route(/@permawebos[_/]web-wallet/, (route) => route.abort());
    await page.goto('/');
    await dialog(page).getByRole('button', { name: 'Move my account' }).click();
    await dialog(page).getByLabel('Wallet password').fill(fixture.password);
    await dialog(page).getByRole('button', { name: 'Open wallet' }).click();
    await expect(dialog(page)).toContainText('Your wallet cannot add keys from this page.');
    for (const claim of fixture.claims) {
      await expect(dialog(page).getByRole('button', { name: `Download recovery kit for ${claim.name}` })).toBeVisible();
    }
    expect(wallet.imports).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem('hyperbeam-account'))).toBeNull();
  });

  test('exports a beta Gateway Wallet with the node cookie', async ({ page }) => {
    await page.goto('/');
    // The beta's sign-up made the node hold a key for this browser, as stock
    // `~secret@1.0/generate?persist=client` does.
    const created = await inPage<number>(
      page,
      `return (await fetch('/~secret@1.0/generate?persist=client', { credentials: 'include', headers: { accept: 'application/json' } })).status;`
    );
    expect(created).toBe(200);
    const exported = await inPage<Array<{ address: string; jwk: Record<string, string> }>>(
      page,
      `const { exportGatewayWallets } = await import('/ui/util/legacyWallet.ts');
       return exportGatewayWallets(location.origin);`
    );
    expect(exported).toHaveLength(1);
    const [{ address: exportedAddress, jwk }] = exported;
    expect(jwk).toMatchObject({ kty: 'RSA', e: 'AQAB' });
    expect(['n', 'd', 'p', 'q', 'dp', 'dq', 'qi'].every((key) => typeof jwk[key] === 'string')).toBe(true);
    expect(exportedAddress).toBe(createHash('sha256').update(Buffer.from(jwk.n, 'base64url')).digest('base64url'));
  });
});
