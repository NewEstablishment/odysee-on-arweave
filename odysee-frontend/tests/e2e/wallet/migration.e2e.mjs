// node tests/e2e/wallet/migration.e2e.mjs --fixture=<legacy fixture> [--page=http://localhost:19652/]
//   [--standin=http://127.0.0.1:19651] [--only=extension|web] [--headed]
//
// The legacy account migration with the real PermawebOS wallets, as the
// unpacked extension and as the hosted web wallet embedded in the page,
// against a running migration environment (odysee-frontend/AGENTS.md "Legacy
// account migration"): the prompt, the keys moved into the wallet with its
// own approvals, signed in as the legacy channel, its writes, a reload, the
// recovery kits, and the beta Gateway Wallet's export. The fixture's session
// token and keys are never printed; a kit is compared by its public keys.
// Evidence goes to $MIGRATION_E2E_EVIDENCE/<timestamp>/{extension,web}/
// (default test-results/migration-e2e/). See README.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ArweaveSigner, createData } from 'warp-arbundles';
import { STORE_ITEM_PATH, STORE_VIDEO_PATH } from '../../../ui/util/nativeWrite.mjs';
import { writeChannel } from '../../scripts/stock-writes.mjs';
import * as W from './permawebos.mjs';

const argument = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const PAGE = new URL(argument('page') || 'http://localhost:19652/');
const BASE = PAGE.origin;
const STANDIN = new URL(argument('standin') || process.env.LEGACY_STANDIN_URL || 'http://127.0.0.1:19651').origin;
const fixturePath = argument('fixture') || process.env.LEGACY_STANDIN_FIXTURE;
assert.ok(fixturePath, 'Pass the legacy fixture as --fixture=<path>');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const only = argument('only');
const headless = !process.argv.includes('--headed');
// Another site than the page (localhost), as the hosted wallet is in production.
const WALLET_URL = `${W.WALLET_ORIGIN}/`;
const MAIN = '@legacy-main';
const LOCKED = 'Your wallet is locked. Unlock it to load your settings and private playlists.';
const PROMPT = 'Move your Odysee account to your own wallet';
// The page's dialog: the spec's `getByRole('dialog')`, less the web wallet's
// window, which is a dialog too while it shows.
const DIALOG = '[role=dialog]:not([data-web-wallet-window])';
const migrationDialog = (page) => page.getByRole('dialog').and(page.locator(':not([data-web-wallet-window])'));
const LEGACY_HOSTS = /(^|\.)odysee\.(com|tv)$|(^|\.)lbry\.(com|tv|io)$/;

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
// A legacy channel's account: the base64url SHA-256 of its claim's compressed key.
const address = (compressed) => b64url(createHash('sha256').update(compressed).digest());
const claims = fixture.claims.map((claim) => ({ ...claim, address: address(Buffer.from(claim.public_key, 'hex')) }));
const main = claims.find((claim) => claim.name === MAIN);
assert.ok(main, `The fixture has no ${MAIN}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.resolve(
  process.env.MIGRATION_E2E_EVIDENCE || path.join(import.meta.dirname, '../../../test-results/migration-e2e'),
  stamp
);
mkdirSync(out, { recursive: true });
console.log(out);

const summary = {
  startedAt: new Date().toISOString(),
  page: PAGE.href,
  standin: STANDIN,
  headless,
  frontend: execFileSync('git', ['-C', import.meta.dirname, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  permawebos: execFileSync('git', ['-C', W.PERMAWEBOS_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  ports: { ...W.PORTS, walletUrl: WALLET_URL },
  fixture: path.basename(fixturePath),
  claims: claims.map(({ name, claim_id, public_key, address }) => ({ name, claim_id, public_key, address })),
  findings: [],
  modes: {},
};
const save = () => writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
const cleanups = [];
const temp = mkdtempSync(path.join(tmpdir(), 'migration-e2e-'));
cleanups.push(async () => rmSync(temp, { recursive: true, force: true }));
async function stopAll() {
  while (cleanups.length)
    await cleanups
      .pop()()
      .catch((error) => console.error('cleanup:', error.message));
}
process.once('SIGINT', () => stopAll().then(() => process.exit(130)));
summary.unhandled = [];
process.on('unhandledRejection', (error) => {
  console.error('unhandled:', error?.message);
  summary.unhandled.push(String(error?.message ?? error));
});

const bundler = await W.startBundlerSink();
cleanups.push(bundler.stop);
const gateway = await W.startGatewaySink();
cleanups.push(gateway.stop);

let hostedBuild;
for (const mode of only ? only.split(',') : ['extension', 'web']) {
  const mark = cleanups.length;
  await runMode(mode).catch((error) => (summary.modes[mode] = { ...summary.modes[mode], error: error.stack }));
  while (cleanups.length > mark)
    await cleanups
      .pop()()
      .catch((error) => console.error('cleanup:', error.message));
  save();
}
summary.finishedAt = new Date().toISOString();
save();
await stopAll();

const failed = Object.entries(summary.modes).flatMap(([mode, result]) => [
  ...(result.error ? [`${mode}: ${result.error.split('\n')[0]}`] : []),
  ...(result.steps ?? []).filter((step) => !step.pass).map((step) => `${mode} ${step.step}: ${step.error}`),
]);
for (const finding of summary.findings) console.log(`finding (${finding.mode}): ${finding.title}`);
console.log(out);
if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}

async function runMode(mode) {
  const dir = path.join(out, mode);
  mkdirSync(dir, { recursive: true });
  const shot = (name) => path.join(dir, name + '.png');
  const result = { steps: [] };
  summary.modes[mode] = result;
  const password = 'harness-' + randomBytes(9).toString('base64url');
  if (mode === 'web') {
    hostedBuild ??= await W.buildHostedWallet({ outDir: path.join(temp, 'hosted-wallet'), clientOrigins: [BASE] });
    const hosted = await W.startHostedWallet({ dir: hostedBuild, clientOrigins: [BASE] });
    cleanups.push(hosted.stop);
  }

  async function step(id, title, browser, run) {
    const entry = { step: id, title };
    const started = Date.now();
    try {
      Object.assign(entry, await run(entry));
      entry.pass = true;
    } catch (error) {
      entry.pass = false;
      entry.error = error.message;
      await browser.page.screenshot({ path: shot(id + '-failure') }).catch(() => {});
      writeFileSync(path.join(dir, id + '-failure.txt'), (await browser.bodyText().catch(() => '')).slice(0, 6000));
    }
    entry.ms = Date.now() - started;
    result.steps.push(entry);
    console.log(`${entry.pass ? 'pass' : 'FAIL'} ${mode} ${id} ${title}${entry.pass ? '' : ': ' + entry.error}`);
    save();
    return entry;
  }

  // 0: the embedded wallet on the page as the dev server serves it, with the
  // wallet as served, then with a wallet host that lets the page embed it.
  if (mode === 'web') {
    const tried = {};
    for (const isolatedWallet of [false, true]) {
      const name = isolatedWallet ? 'as-served-wallet-coep' : 'as-served';
      const dev = await openBrowser(mode, {
        shot,
        password,
        name,
        log: (result[name] = {}),
        asServed: true,
        isolatedWallet,
      });
      const id = isolatedWallet ? '0b' : '0a';
      tried[id] = await step(
        id,
        `the embedded wallet on the page as the dev server serves it${isolatedWallet ? ', the wallet sending COEP and CORP' : ''}`,
        dev,
        async (entry) => {
          const response = await dev.page.goto(dev.url('/'));
          entry.headers = {
            'cross-origin-opener-policy': response.headers()['cross-origin-opener-policy'] ?? null,
            'cross-origin-embedder-policy': response.headers()['cross-origin-embedder-policy'] ?? null,
          };
          await dev.handsOff();
          entry.crossOriginIsolated = await dev.read('crossOriginIsolated');
          entry.connect = await dev.connectFromClick(60_000);
          await delay(3000);
          await dev.quietShot(`${id}-as-served`);
          entry.walletFrame = dev.net.log
            .filter(({ url }) => url.startsWith(`${W.WALLET_ORIGIN}/?`))
            .map(({ status, failure }) => ({ status, failure }));
          entry.windows = dev.windows.log.map(briefWindow);
        }
      );
      await dev.close();
    }
    const [a, b] = [tried['0a'], tried['0b']];
    if (!a.connect?.address)
      summary.findings.push({
        mode,
        title: `The embedded web wallet cannot work on the dev server's page: connect() fails ("${a.connect?.error}")`,
        behaviour: [
          `The page is served with ${JSON.stringify(a.headers)} (crossOriginIsolated ${a.crossOriginIsolated}).`,
          `As served, the wallet's frame load fails (${a.walletFrame?.map(({ failure, status }) => failure || status).join(', ') || 'no request'}) and the client's handshake times out; its approval window shows ${JSON.stringify(a.windows?.find(({ kind }) => kind !== 'window')?.shown ?? null)}.`,
          `With the wallet's documents sending COEP credentialless and CORP cross-origin, the frame loads (${b.walletFrame?.map(({ failure, status }) => failure || status).join(', ') || 'no request'}) but connect() fails with "${b.connect?.error}": COOP same-origin severs the approval window's opener, through which it reaches the wallet.`,
          'The production server (web/index.js) sends neither header: the web wallet runs below get the page without them.',
        ].join(' '),
        where:
          'odysee-frontend vite.config.ts:1123-1126 (server.headers); PermawebOS platforms/web/package/src/client.ts:536-546 (handshake timeout), :644-660 (window closed); platforms/web/common/api/wallet/trustedWindowBridge.ts:71,133-137 (opener)',
        screenshots: [shot('0a-as-served'), shot('0b-as-served')],
      });
  }

  // 1 to 7: the legacy session, in one profile.
  const browser = await openBrowser(mode, { shot, password, name: 'session', log: (result.session = {}) });
  const { page, windows, net } = browser;
  const mainChoice =
    mode === 'web'
      ? { provider: 'web', url: WALLET_URL, address: main.address }
      : { provider: 'permaweb', address: main.address };

  await step('1', `with the legacy session the page asks "${PROMPT}"`, browser, async () => {
    await browser.context.addCookies([{ name: 'auth_token', value: fixture.token, url: BASE + '/' }]);
    await page.goto(browser.url('/'));
    const text = await browser.handsOff();
    await browser.quietShot('1-prompt');
    assert.ok(text.includes(PROMPT), 'No migration prompt');
    return { windows: browser.windowsSince({ windows: 0 }) };
  });

  await step('2', `the password opens the legacy wallet, and ${MAIN} is chosen`, browser, async () => {
    const dialog = migrationDialog(page);
    await dialog.getByRole('button', { name: 'Move my account' }).click();
    await dialog.getByText('locked with a password').waitFor({ timeout: 60_000 });
    await dialog.getByLabel('Wallet password').fill(fixture.password);
    await dialog.getByRole('button', { name: 'Open wallet' }).click();
    for (const claim of claims) await dialog.getByText(claim.name, { exact: true }).waitFor({ timeout: 60_000 });
    await dialog.getByText(MAIN, { exact: true }).click();
    await page.screenshot({ path: shot('2-choose') });
    return { shown: (await dialog.innerText()).replace(/\s+/g, ' ') };
  });

  await step('3', "each key is approved in the wallet's own window", browser, async (entry) => {
    if (mode === 'web') entry.setup = await browser.setUpWebWallet({ network: true });
    entry.move = await browser.move(MAIN);
    await browser.quietShot('3-moved');
    assert.ok(entry.move.signedIn, `Not signed in: ${entry.move.attempts.at(-1)?.error || 'no answer'}`);
    const imports = entry.move.windows.filter(({ kind }) => kind === 'import');
    entry.imported = imports.map(({ shown }) => shown?.match(/Name\s*(@[\w-]+)/)?.[1]);
    assert.deepEqual(
      [...entry.imported].sort(),
      claims.map(({ name }) => name).sort(),
      'Not one import approval per key'
    );
    assert.equal(entry.imported.at(-1), MAIN, `${MAIN} was not imported last`);
  });

  // A click on "Move to my wallet" for each window the wallet needs.
  const moved = result.steps.find(({ step }) => step === '3')?.move;
  if (moved?.attempts.length > 1) {
    const last = moved.windows.at(-1);
    summary.findings.push({
      mode,
      title: `Moving ${claims.length} keys takes ${moved.attempts.length} clicks on "Move to my wallet"`,
      behaviour: [
        `After each wallet window the next importKey finds no user activation (the window took it), so the client throws "${moved.attempts[0].error}"; the page shows it and the user clicks again.`,
        `Windows per click: ${JSON.stringify(moved.attempts.map(({ windows }) => windows))}.`,
        last?.kind === 'flash'
          ? `The last click's window, sign-in's connect() to a wallet that already granted it, closes after ${last.closedAfterMs} ms without asking: only importKey and auto-signed calls are tried without a window first.`
          : '',
      ].join(' '),
      where:
        'PermawebOS platforms/web/package/src/client.ts:589-596 (user-action-required), :571-585 (only importKey and auto-signed methods first without a window), :59 (connect needs one); odysee-frontend ui/util/legacyMigration.ts:132-147 (one importKey per key from one click), ui/component/legacyMigration/view.tsx:94-95, ui/util/hyperbeamAccount.ts:89 (connect on sign-in)',
      screenshot: shot('3-moved'),
    });
  }

  await step('4', `signed in as ${MAIN}; the wallet holds the three keys, ${MAIN}'s active`, browser, async () => {
    const shown = await browser.dialogState();
    assert.ok(shown?.text.includes(`You are signed in as ${MAIN} with your own wallet.`), 'The page does not say so');
    const account = await browser.read(`JSON.parse(localStorage.getItem('hyperbeam-account'))`);
    assert.deepEqual(account, { id: main.claim_id, name: MAIN, wallet: mainChoice });
    const held = await browser.walletState();
    const addresses = held.wallets.map(({ address }) => address);
    for (const claim of claims) assert.ok(addresses.includes(claim.address), `The wallet does not hold ${claim.name}`);
    const active = await browser.activeAddress();
    assert.equal(active, main.address, "The wallet's active address is not the legacy channel's");
    assert.equal(held.wallets.find(({ id }) => id === held.activeWalletId)?.address, main.address);
    return { account, wallet: held, active };
  });

  // The kits are offered with the result of the move, before the reload.
  await step('7', 'a recovery kit downloads for each channel, holding its key', browser, async () => {
    const kits = [];
    for (const claim of claims) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        migrationDialog(page)
          .getByRole('button', { name: `Download recovery kit for ${claim.name}` })
          .click(),
      ]);
      const file = path.join(temp, `${mode}-kit.txt`);
      await download.saveAs(file);
      await download.delete();
      kits.push({
        name: claim.name,
        filename: download.suggestedFilename(),
        ...checkKit(readFileSync(file, 'utf8'), claim),
      });
      rmSync(file);
    }
    await page.screenshot({ path: shot('7-kits') });
    for (const kit of kits) {
      assert.ok(kit.hexMatches && kit.jwkMatches, `${kit.name}'s kit does not hold its key`);
      assert.ok(kit.claimId && kit.address, `${kit.name}'s kit does not name its claim and address`);
    }
    return { kits };
  });

  const title = `Migrated ${mode} ${stamp.slice(11, 19)}`;
  const comment = `A comment from ${MAIN} through the ${mode} wallet, ${stamp}`;
  const channel = `/${MAIN}:${main.claim_id}`;
  // The test node holds the fixture's channels and no video: the comment goes
  // on the channel's own discussion.
  const discussion = `${channel}?view=discussion`;
  await step(
    '5',
    `as ${MAIN}: edit the profile title and comment; each item is the channel's, dispatched`,
    browser,
    async (entry) => {
      let before = browser.mark();
      // Continue reloads the page.
      await Promise.all([
        page.waitForEvent('load', { timeout: 60_000 }),
        migrationDialog(page).getByRole('button', { name: 'Continue' }).click(),
      ]);
      const text = await browser.handsOff();
      await browser.quietShot('5-after-continue');
      entry.afterContinue = { locked: text.includes(LOCKED), windows: browser.windowsSince(before) };
      if (mode === 'web') {
        assert.deepEqual(entry.afterContinue.windows, [], 'A wallet window opened on load');
        if (entry.afterContinue.locked) entry.afterContinue.unlock = await browser.unlock();
      }
      // In the page, as a user goes: a reload would lock the web wallet.
      before = browser.mark();
      await browser.go(`${channel}?view=edit`);
      const displayName = page.locator('input[name="profile_display_name"]');
      await displayName.waitFor({ timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector('input[name="profile_display_name"]').value, null, {
        timeout: 60_000,
      });
      entry.titleBefore = await displayName.inputValue();
      await displayName.fill(title);
      await page.getByRole('button', { name: 'Save profile', exact: true }).click();
      await page.waitForURL((url) => !url.search.includes('view=edit'), { timeout: 60_000 });
      await browser.settle(before);
      await page.screenshot({ path: shot('5-edited') });
      entry.edit = await browser.checkWrite(before, 'profile title');

      before = browser.mark();
      await browser.go(discussion);
      const box = page.locator('textarea#create__comment').first();
      await box.waitFor({ timeout: 60_000 });
      await box.fill(comment);
      await page
        .locator('form.comment-create')
        .getByRole('button', { name: /^Comment$/ })
        .click();
      await page.locator('li.comment', { hasText: comment }).first().waitFor({ timeout: 60_000 });
      await browser.settle(before);
      await page.screenshot({ path: shot('5-commented') });
      entry.comment = await browser.checkWrite(before, 'comment');

      await browser.go('/');
      await browser.go(channel);
      await page.getByText(title, { exact: true }).first().waitFor({ timeout: 60_000 });
      await page.screenshot({ path: shot('5-channel-page') });
      for (const write of [entry.edit, entry.comment]) browser.assertWrite(write, main.address);
    }
  );

  await step('6', 'after a reload: still signed in, the edit and the comment are there', browser, async (entry) => {
    const before = browser.mark();
    await page.reload();
    const text = await browser.handsOff();
    await browser.quietShot('6-on-load');
    entry.locked = text.includes(LOCKED);
    entry.prompt = text.includes(PROMPT);
    entry.windowsOnLoad = browser.windowsSince(before);
    assert.equal(entry.prompt, false, 'The migration prompt shows again');
    if (mode === 'web') {
      assert.deepEqual(entry.windowsOnLoad, [], 'A wallet window opened on load');
      assert.ok(entry.locked, 'No Unlock banner');
      entry.unlock = await browser.unlock();
      assert.ok(entry.unlock.unlocked, 'Unlock did not unlock');
    }
    entry.account = await browser.read(`JSON.parse(localStorage.getItem('hyperbeam-account'))`);
    assert.deepEqual(entry.account, { id: main.claim_id, name: MAIN, wallet: mainChoice });
    await page.getByText(title, { exact: true }).first().waitFor({ timeout: 60_000 });
    await page.screenshot({ path: shot('6-reloaded') });
    await browser.go(discussion);
    await page.locator('li.comment', { hasText: comment }).first().waitFor({ timeout: 60_000 });
    await page.screenshot({ path: shot('6-reloaded-comment') });
    entry.windows = browser.windowsSince(before);
    entry.notices = [
      ...new Set(
        (await browser.bodyText())
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => /^(Unable|Failed)/.test(line))
      ),
    ];
  });

  // Private data for a legacy channel: the page's decrypt and the wallet's answer.
  const refused = result.session.walletMessages.filter(
    ({ type, error }) => type === 'RESPONSE' && /Invalid decryption options/.test(error?.message ?? error ?? '')
  );
  if (refused.length)
    summary.findings.push({
      mode,
      title: `The wallet refuses the page's ECIES-secp256k1 decrypt for ${MAIN} (${refused.length}x): "Invalid decryption options."`,
      behaviour: `The page asks \`decrypt(data, { name: "ECIES-secp256k1", label: <bytes> })\`; PermawebOS takes an ECIES label only as a string. The page shows ${JSON.stringify(result.steps.find(({ step }) => step === '6')?.notices ?? [])}.`,
      where:
        "odysee-frontend ui/util/walletSigner.ts:303 with ui/util/weavemail.ts:11 (label is a Uint8Array); the spec's test wallet takes bytes (tests/scripts/test-wallet.mjs:97); PermawebOS core/api/wallet/browserWalletApi.ts:214-216 (eciesLabel), :1390-1392, core/api/wallet/ecies.ts:17,30 (label: string)",
      screenshot: shot('6-reloaded-comment'),
    });

  await step(
    'net',
    'no page request leaves the machine; the stand-in gets only the two migration calls',
    browser,
    async () =>
      browser.networkReport({ legacy: [`POST ${STANDIN}/api/v1/proxy?m=channel_list`, `POST ${STANDIN}/sync/get`] })
  );
  result.windows = windows.log.map(briefWindow);
  writeFileSync(
    path.join(dir, 'requests.json'),
    JSON.stringify(
      net.log.map(({ body, ...request }) => request),
      null,
      1
    ) + '\n'
  );
  await browser.close();

  // 8: a beta Gateway Wallet, in a new profile with no legacy session.
  const beta = await openBrowser(mode, { shot, password, name: 'gateway', log: (result.gateway = {}) });
  await step(
    '8',
    'a beta Gateway Wallet: the page offers its export, the key lands in the wallet',
    beta,
    async (entry) => {
      await beta.page.goto(beta.url('/'));
      entry.onLoad = { prompt: (await beta.handsOff()).includes(PROMPT) };
      // The beta's sign-up made the node hold a key for this browser.
      entry.generated = await beta.page.evaluate(async () => {
        const response = await fetch('/~secret@1.0/generate?persist=client', {
          credentials: 'include',
          headers: { accept: 'application/json' },
        });
        let body = {};
        try {
          body = JSON.parse(await response.text());
        } catch {}
        // Names and addresses only: the reply may carry the key.
        const addresses = Object.entries(body || {}).filter(
          ([key, value]) => /address|keyid/i.test(key) && typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
        );
        return { status: response.status, keys: Object.keys(body || {}), addresses: Object.fromEntries(addresses) };
      });
      entry.cookies = (await beta.context.cookies()).map(({ name, domain, httpOnly }) => ({ name, domain, httpOnly }));
      assert.equal(entry.generated.status, 200, 'The node made no Gateway Wallet');
      await beta.page.reload();
      const text = await beta.handsOff();
      await beta.quietShot('8a-cookie-only');
      entry.cookieOnly = { prompt: text.includes(PROMPT), dialog: (await beta.dialogState())?.text ?? null };
      if (!entry.cookieOnly.prompt) {
        summary.findings.push({
          mode,
          title: 'A beta Gateway cookie alone gets no export prompt',
          behaviour:
            "After `~secret@1.0/generate?persist=client` and a reload the page shows no dialog: it offers the Gateway export only when localStorage holds the beta's saved account (an `hyperbeam-account` or `hyperbeam-account-saved` with an id and a name and no wallet); the cookie is not readable from the page.",
          where:
            'ui/util/legacyMigration.ts:52-62 (gatewayAccount), :71 (the gateway source needs it); decisions/self-custody.md:102',
          screenshot: shot('8a-cookie-only'),
        });
      }
      // The beta's channel, as its sign-up wrote it: signed by the Gateway
      // key. The key comes from the page's own export, as the spec takes it,
      // and is never printed or saved.
      const exported = await beta.page.evaluate(async () => {
        const { exportGatewayWallets } = await import('/ui/util/legacyWallet.ts');
        return exportGatewayWallets(location.origin);
      });
      assert.equal(exported.length, 1, 'The node did not export one Gateway key');
      const [gateway] = exported;
      entry.exportedAddress = gateway.address;
      const node = await beta.read(`import('/ui/util/hyperbeamDevices.ts').then((m) => m.hyperbeamNodeBase())`);
      const name = `@beta-${mode}-${randomBytes(3).toString('hex')}`;
      const { id } = await writeChannel(node, name, gatewayWallet(gateway));
      const saved = { id, name };
      entry.betaChannel = { ...saved, owner: gateway.address, node };
      // As the beta left a browser: its account with no wallet, signed in
      // (`hyperbeam-account`) or signed out (`hyperbeam-account-saved`).
      entry.savedAccount = {};
      let offered;
      for (const key of ['hyperbeam-account', 'hyperbeam-account-saved']) {
        await beta.page.evaluate(
          ([name, value]) => {
            localStorage.removeItem('hyperbeam-account');
            localStorage.removeItem('hyperbeam-account-saved');
            localStorage.setItem(name, JSON.stringify(value));
          },
          [key, saved]
        );
        await beta.page.reload();
        const shown = await beta.handsOff();
        await beta.quietShot(`8b-${key}`);
        entry.savedAccount[key] = {
          prompt: shown.includes(PROMPT),
          keptAfterLoad: (await beta.read(`localStorage.getItem('${key}')`)) !== null,
        };
        if (entry.savedAccount[key].prompt) {
          offered = key;
          break;
        }
      }
      const signedInBeta = entry.savedAccount['hyperbeam-account'];
      if (!signedInBeta.prompt)
        summary.findings.push({
          mode,
          title: 'A beta account saved as signed in (`hyperbeam-account`, no wallet) gets no export prompt',
          behaviour: `The record is ${signedInBeta.keptAfterLoad ? 'kept' : 'gone after the load'}: legacyMigrationSource asks getHyperbeamAccount() first, whose read() removes an account with no wallet, so gatewayAccount() then finds none.`,
          where:
            'ui/util/legacyMigration.ts:68 then :71; ui/util/hyperbeamAccount.ts:22-25 (read removes it); ui/util/legacyMigration.ts:54-62 (gatewayAccount)',
          screenshot: shot('8b-hyperbeam-account'),
        });
      assert.ok(offered, "No export prompt with the beta's saved account either");
      const dialog = migrationDialog(beta.page);
      await dialog.getByRole('button', { name: 'Move my account' }).click();
      await dialog.getByText(saved.name, { exact: true }).waitFor({ timeout: 60_000 });
      await beta.page.screenshot({ path: shot('8b-choose') });
      if (mode === 'web') entry.setup = await beta.setUpWebWallet({ network: false });
      entry.move = await beta.move(saved.name);
      await beta.quietShot('8b-moved');
      const imported = entry.move.windows.find(({ kind }) => kind === 'import');
      assert.ok(imported, 'The wallet was not asked to import the key');
      // The window shows the address shortened: its first and last characters.
      const [, head, tail] = imported.shown?.match(/Address\s*([\w-]+)\.\.\.([\w-]+)/) ?? [];
      entry.importedAddress = { head, tail };
      entry.wallet = await beta.walletState();
      entry.active = await beta.activeAddress();
      assert.ok(
        head && gateway.address.startsWith(head) && gateway.address.endsWith(tail),
        'The wallet was asked to import another key'
      );
      assert.ok(
        entry.wallet.wallets.some(({ address }) => address === gateway.address),
        'The wallet does not hold the exported key'
      );
      assert.equal(entry.active, gateway.address, "The exported key is not the wallet's active account");
      entry.signIn = entry.move.signedIn
        ? { signedIn: true, account: await beta.read(`JSON.parse(localStorage.getItem('hyperbeam-account'))`) }
        : { signedIn: false, error: entry.move.attempts.at(-1)?.error };
      assert.ok(entry.signIn.signedIn, `Not signed in with the exported key: ${entry.signIn.error}`);
      assert.deepEqual(
        { id: entry.signIn.account.id, name: entry.signIn.account.name, address: entry.signIn.account.wallet?.address },
        { ...saved, address: gateway.address }
      );
    }
  );
  await step('8-net', 'no page request leaves the machine; no legacy call without a session', beta, async () =>
    beta.networkReport({ legacy: [] })
  );
  result.gatewayWindows = beta.windows.log.map(briefWindow);
  writeFileSync(
    path.join(dir, 'requests-gateway.json'),
    JSON.stringify(
      beta.net.log.map(({ body, ...request }) => request),
      null,
      1
    ) + '\n'
  );
  await beta.close();
}

// A fresh profile with the mode's wallet, and what the harness does in it.
async function openBrowser(mode, { shot, password, name, log, asServed = false, isolatedWallet = false }) {
  let context, worker;
  const profileDir = path.join(temp, `${mode}-${name}`);
  if (mode === 'extension') {
    ({ context, worker } = await W.launchExtension({ profileDir, headless }));
  } else {
    ({ context } = await W.launchBrowser({ profileDir, headless }));
  }
  cleanups.push(() => context.close());
  // The dev server makes the page cross-origin isolated, which the embedded
  // wallet cannot work in (step 0); the web wallet's runs get the page's
  // documents without those two headers, as its production server sends them.
  // A document the harness answers has no address space, so Chrome would ask
  // before it reaches loopback (the stand-in, the wallet): that is granted.
  if (mode === 'web' && !asServed) {
    await context.grantPermissions(['local-network-access'], { origin: BASE });
    await context.route(`${BASE}/**`, async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const response = await route.fetch();
      const headers = response.headers();
      delete headers['cross-origin-opener-policy'];
      delete headers['cross-origin-embedder-policy'];
      await route.fulfill({ response, headers });
    });
  }
  // A wallet host that lets an isolated page embed its documents.
  if (isolatedWallet)
    await context.route(`${W.WALLET_ORIGIN}/**`, async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const response = await route.fetch();
      const headers = {
        ...response.headers(),
        'cross-origin-embedder-policy': 'credentialless',
        'cross-origin-resource-policy': 'cross-origin',
      };
      await route.fulfill({ response, headers });
    });
  const net = traceNetwork(context);
  log.walletMessages = [];
  log.activation = [];
  context.on('console', (message) => {
    const [, kind, json] = message.text().match(/^__harness:(\w+) (.*)$/s) ?? [];
    if (kind === 'wallet') log.walletMessages.push({ at: Date.now(), ...JSON.parse(json) });
    else if (kind === 'activation') log.activation.push({ at: Date.now(), ...JSON.parse(json) });
    else if (kind === 'connected') log.connected = JSON.parse(json);
  });
  // The page reports through its console: an exposeBinding call is answered
  // by an evaluation, which counts as the user's activation.
  await context.addInitScript(() => {
    const debug = console.debug.bind(console);
    const tell = (kind, value) => debug(`__harness:${kind} ${JSON.stringify(value)}`);
    // When the page has the user's activation, which lets the web wallet open
    // a window, and every window it opens.
    if (window === top && navigator.userActivation) {
      let active = navigator.userActivation.isActive;
      setInterval(() => {
        if (navigator.userActivation.isActive === active) return;
        active = !active;
        tell('activation', { in: location.host, active });
      }, 50);
      const open = window.open;
      window.open = function (url) {
        tell('activation', {
          in: location.host,
          active: navigator.userActivation.isActive,
          open: String(url).split('?')[0],
        });
        return open.apply(this, arguments);
      };
    }
    // The wallet's protocol, method names and outcomes only.
    const types = {
      PERMAWEBOS_WEB_WALLET_REQUEST: 'REQUEST',
      PERMAWEBOS_WEB_WALLET_RESPONSE: 'RESPONSE',
      PERMAWEB_CONNECT_API_CALL: 'REQUEST',
      PERMAWEB_CONNECT_API_RESPONSE: 'RESPONSE',
    };
    window.addEventListener('message', ({ data }) => {
      const type = types[data?.type];
      if (!type) return;
      const { id, method, error, approvalChannelId } = data;
      tell('wallet', { in: location.host, type, id, method, error, window: Boolean(approvalChannelId) });
    });
  });
  const windows = watchWindows(context, { password, shot, prefix: name === 'session' ? '' : `${name}-` });

  // The wallet, set up through its own screens with the local sinks.
  if (mode === 'extension') {
    const walletPage = await context.newPage();
    await walletPage.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
    log.setup = await W.setUpWallet(walletPage, {
      password,
      bundlerUrl: W.BUNDLER_URL,
      gatewayUrl: W.GATEWAY_URL,
      ...(name === 'session' && {
        screenshots: { network: shot('0-wallet-network'), signing: shot('0-wallet-signing') },
      }),
    });
    await walletPage.close();
    // Its screen lists the routes before its background has stored them.
    const deadline = Date.now() + 15_000;
    const stored = () =>
      worker.evaluate(
        async () => (await chrome.storage.local.get('permawebosNetworkSettings')).permawebosNetworkSettings?.gatewayUrl
      );
    while ((await stored()) !== W.GATEWAY_URL && Date.now() < deadline) await delay(100);
    log.walletConfiguredAt = Date.now();
  }

  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  // Playwright's own calls into the page count as the user's activation for
  // 5 s, and the web wallet opens a window only with it. While the wallet may
  // ask, the harness reads the page through CDP, as a user who only looks.
  const cdp = await context.newCDPSession(page);
  const read = async (expression) => {
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const mark = () => ({
    at: Date.now(),
    net: net.log.length,
    uploads: bundler.uploads.length,
    windows: windows.log.length,
  });
  const windowsSince = (before) =>
    windows.log.slice(before.windows).map(({ kind, url }) => `${kind} ${url.replace(/\?.*/, '')}`);

  const browser = {
    context,
    page,
    net,
    windows,
    read,
    mark,
    windowsSince,
    url: (route) => BASE + route + (mode === 'web' ? `?web-wallet=${encodeURIComponent(WALLET_URL)}` : ''),
    bodyText: () => read('document.body.innerText'),
    async close() {
      await context.close();
    },
    // After a load, until the wallet has been quiet for a while.
    async handsOff(quietMs = 8000) {
      await page.waitForLoadState('load');
      const end = Date.now() + 60_000;
      let [last, quiet] = [log.walletMessages.length, Date.now()];
      while (Date.now() - quiet < quietMs && Date.now() < end) {
        await delay(250);
        if (log.walletMessages.length !== last) [last, quiet] = [log.walletMessages.length, Date.now()];
      }
      return String((await read('document.body.innerText')) ?? '');
    },
    async quietShot(name) {
      const { data } = await cdp.send('Page.captureScreenshot', {});
      writeFileSync(shot(name), Buffer.from(data, 'base64'));
    },
    dialogState: () =>
      read(`(() => {
        const dialog = document.querySelector('${DIALOG}');
        return dialog && { text: dialog.innerText, error: dialog.querySelector('.error__text')?.innerText || '' };
      })()`),
    // The page's own navigation: a load would lock the web wallet again.
    async go(route) {
      await page.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      }, route);
      await delay(1000);
    },
    async activeAddress() {
      return read(
        mode === 'web'
          ? `import('/ui/util/webWallet.ts').then((m) => m.embeddedWebWallet().provider.getActiveAddress())`
          : 'window.permawebConnect.getActiveAddress()'
      );
    },
    // The wallets the wallet holds, as its own storage has them: names,
    // addresses and public keys only.
    async walletState() {
      const pick = (state) => ({
        activeWalletId: state.activeWalletId,
        wallets: (state.wallets || []).map(({ id, name, address, dataItemAddress, ethereumAddress, method }) => ({
          id,
          name,
          address,
          dataItemAddress,
          ethereumAddress,
          method,
        })),
      });
      if (mode === 'extension')
        return pick(await worker.evaluate(() => chrome.storage.local.get(['wallets', 'activeWalletId'])));
      // The frame's storage, which is the page's partition of the wallet's.
      const frame = page.frames().find((candidate) => candidate.url().startsWith(`${W.WALLET_ORIGIN}/?`));
      assert.ok(frame, 'The embedded wallet is not on the page');
      return pick(
        await frame.evaluate(() => ({
          wallets: JSON.parse(localStorage.getItem('permawebos:web:wallets') || '[]'),
          activeWalletId: JSON.parse(localStorage.getItem('permawebos:web:activeWalletId') || 'null'),
        }))
      );
    },
    // A new user's web wallet: `connect()` from a click on the page, whose
    // window sets up an account. With `network`, its settings window points
    // it at the local sinks and auto-signs.
    async connectFromClick(timeoutMs) {
      log.connected = null;
      await page.evaluate(async () => {
        const [{ connectWallet }, { webWalletUrl }] = await Promise.all([
          import('/ui/util/walletSigner.ts'),
          import('/ui/util/webWallet.ts'),
        ]);
        const tell = (value) => console.debug(`__harness:connected ${JSON.stringify(value)}`);
        addEventListener(
          'click',
          () =>
            connectWallet({ provider: 'web', url: webWalletUrl() }).then(
              ({ address }) => tell({ address }),
              (error) => tell({ error: error.message })
            ),
          { once: true, capture: true }
        );
      });
      // A click on the dialog's text, or on the page beside the sidebar.
      if (await read(`Boolean(document.querySelector('${DIALOG} p'))`))
        await migrationDialog(page).locator('p').first().click();
      else await page.mouse.click(5, 300);
      const end = Date.now() + timeoutMs;
      while (!log.connected && Date.now() < end) await delay(250);
      return log.connected ?? { error: 'no answer' };
    },
    async setUpWebWallet({ network }) {
      const before = mark();
      const connected = await browser.connectFromClick(180_000);
      assert.ok(connected.address, `connect() failed: ${connected.error}`);
      const setup = { connected, windows: windows.log.slice(before.windows).map(briefWindow) };
      if (network) setup.network = await configureWebWallet();
      // Until the harness's own activation has run out.
      const quiet = Date.now() + 15_000;
      while ((await read('navigator.userActivation.isActive')) && Date.now() < quiet) await delay(250);
      return setup;
    },
    // "Move to my wallet", and again from a click each time the page says the
    // wallet needs one, until signed in or the page gives up.
    async move(choice) {
      const before = mark();
      const attempts = [];
      let signedIn = false;
      for (let attempt = 1; attempt <= 6 && !signedIn; attempt++) {
        const at = mark();
        await migrationDialog(page).getByRole('button', { name: 'Move to my wallet' }).click();
        let state;
        const end = Date.now() + 180_000;
        while (Date.now() < end) {
          await delay(500);
          state = await browser.dialogState();
          if (state?.text.includes('You are signed in as')) break;
          if (state?.error && !state.text.includes('Waiting for your wallet')) break;
        }
        signedIn = Boolean(state?.text.includes(`You are signed in as ${choice}`));
        attempts.push({
          attempt,
          error: signedIn ? undefined : state?.error || 'timed out',
          windows: windowsSince(at),
        });
        if (!signedIn && !/ask again from a click/.test(state?.error || '')) break;
      }
      await delay(1500);
      return { signedIn, attempts, windows: windows.log.slice(before.windows).map(briefWindow) };
    },
    // The Unlock banner's button, and what it opens.
    async unlock() {
      const before = mark();
      await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      const unlocked = await page
        .getByText(LOCKED)
        .waitFor({ state: 'hidden', timeout: 120_000 })
        .then(
          () => true,
          () => false
        );
      await delay(2000);
      return { unlocked, windows: windows.log.slice(before.windows).map(briefWindow) };
    },
    // Until the page has stopped storing and the bundler sink receiving.
    async settle(before, quietMs = 4000) {
      const count = () => net.log.length - before.net + bundler.uploads.length;
      const end = Date.now() + 60_000;
      while (bundler.uploads.length === before.uploads && Date.now() < end) await delay(250);
      let [last, quiet] = [count(), Date.now()];
      while (Date.now() - quiet < quietMs) {
        await delay(500);
        if (count() !== last) [last, quiet] = [count(), Date.now()];
      }
    },
    // One action's writes: the items stored, who signed them, what was dispatched.
    async checkWrite(before, name) {
      const posts = net.log
        .slice(before.net)
        .filter(
          ({ method, url }) => method === 'POST' && [BASE + STORE_ITEM_PATH, BASE + STORE_VIDEO_PATH].includes(url)
        );
      const stored = await Promise.all(
        posts.map(async (post) => {
          const item = await W.verifyItem(post.body);
          return {
            id: item.id,
            valid: item.valid,
            type: item.type,
            owner: item.compressedOwner ? address(Buffer.from(item.compressedOwner, 'base64url')) : item.ownerAddress,
            status: post.status,
            tags: Object.fromEntries(item.tags.map(({ name, value }) => [name, value])),
          };
        })
      );
      const dispatched = await Promise.all(
        bundler.uploads.slice(before.uploads).map(async (upload) => {
          const item = await W.verifyItem(upload.body);
          const inner = await Promise.all(
            W.unbundleItems(item.data).map(async ({ bytes }) => (await W.verifyItem(bytes)).id)
          );
          return {
            id: upload.id,
            valid: item.valid,
            owner: item.compressedOwner ? address(Buffer.from(item.compressedOwner, 'base64url')) : item.ownerAddress,
            path: upload.path,
            inner,
          };
        })
      );
      return {
        name,
        stored: stored.map(({ tags, ...item }) => ({ ...item, kind: tags.Type || tags.device || tags.type })),
        dispatched,
        windows: windows.log.slice(before.windows).map(briefWindow),
      };
    },
    assertWrite(write, owner) {
      assert.ok(write.stored.length > 0, `${write.name}: nothing was stored`);
      for (const item of write.stored) {
        assert.ok(item.valid, `${write.name}: ${item.id} has a bad signature`);
        assert.equal(item.owner, owner, `${write.name}: ${item.id} is not the channel's`);
        assert.equal(item.status, 200, `${write.name}: storing ${item.id} answered ${item.status}`);
      }
      const inner = write.dispatched.flatMap(({ inner }) => inner);
      for (const item of write.stored)
        assert.ok(inner.includes(item.id), `${write.name}: ${item.id} was not dispatched`);
      for (const bundle of write.dispatched)
        assert.equal(bundle.owner, owner, `${write.name}: dispatched by another key`);
    },
    async networkReport({ legacy }) {
      const fromPage = net.log.filter(({ source }) => source === 'page');
      const offMachine = fromPage.filter(
        ({ url }) => /^https?:/.test(url) && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(url).hostname)
      );
      const legacyCalls = [
        ...new Set(
          fromPage
            .filter(({ url }) => new URL(url).origin === STANDIN || LEGACY_HOSTS.test(new URL(url).hostname))
            .map(({ method, url }) => `${method} ${new URL(url).origin}${new URL(url).pathname}${new URL(url).search}`)
        ),
      ].sort();
      const report = {
        pageRequests: fromPage.length,
        offMachine: countBy(offMachine, ({ url }) => new URL(url).host + new URL(url).pathname),
        legacyCalls,
        tokenInUrl: net.log.filter(({ url }) => url.includes(fixture.token)).length,
        walletOffMachine: countBy(
          net.log.filter(
            ({ source, url }) =>
              source !== 'page' && /^https?:/.test(url) && !/^(127\.0\.0\.1|localhost)$/.test(new URL(url).hostname)
          ),
          ({ url, at, asked }) =>
            `${at < (log.walletConfiguredAt ?? 0) ? 'before setup' : 'after setup'}: ${new URL(url).host}${new URL(url).pathname} ${asked?.match(/query (\w+)/)?.[1] ?? ''}`.trim()
        ),
      };
      assert.deepEqual(report.offMachine, {}, 'The page asked a host off this machine');
      assert.deepEqual(report.legacyCalls, legacy, 'Other legacy calls');
      assert.equal(report.tokenInUrl, 0, 'The session token is in a URL');
      return report;
    },
  };
  return browser;

  // The embedded wallet's settings window, opened from its own screen.
  async function configureWebWallet() {
    const opened = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[src*="permawebos-web-wallet"]');
      let fiber = iframe?.[Object.keys(iframe).find((key) => key.startsWith('__reactFiber$'))];
      for (; fiber; fiber = fiber.return) {
        if (typeof fiber.memoizedProps?.provider?.open === 'function') {
          fiber.memoizedProps.provider.open();
          return true;
        }
      }
      return false;
    });
    assert.ok(opened, "Could not open the embedded wallet through the page's provider");
    const frame = page.frames().find((candidate) => candidate.url().startsWith(W.WALLET_ORIGIN));
    // Headless Chromium sends the frame no focus event when a wallet window closes.
    await frame.evaluate(() => dispatchEvent(new Event('focus')));
    const actions = frame.getByRole('button', { name: 'Wallet actions', exact: true });
    await actions.waitFor({ timeout: 30_000 });
    await actions.click({ force: true });
    const settingsWindow = context.waitForEvent('page', { timeout: 30_000 });
    await frame.getByRole('button', { name: 'Settings', exact: true }).click({ force: true });
    const settings = await settingsWindow;
    const network = await W.setNetworkInUi(settings, {
      gatewayUrl: W.GATEWAY_URL,
      bundlerUrl: W.BUNDLER_URL,
      screenshot: shot('0-wallet-network'),
    });
    const signing = await W.ensureAutoSignInUi(settings, { screenshot: shot('0-wallet-signing') });
    await settings.close();
    log.walletConfiguredAt = Date.now();
    // Its close button is disabled until the wallet has taken the settings back.
    const close = page.getByRole('button', { name: 'Close wallet' });
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Close wallet"]')?.disabled === false,
      null,
      { timeout: 30_000 }
    );
    await close.click({ force: true });
    await close.waitFor({ state: 'hidden' });
    return { network, signing };
  }
}

// A kit, checked by public keys only: the `0x` key and the JWK each derive
// the claim's key, and the kit names the claim and the account.
function checkKit(text, claim) {
  const hex = text.match(/^0x([0-9a-f]{64})$/m)?.[1];
  const jwk = JSON.parse(text.trim().split('\n').at(-1));
  const fromHex = hex ? Buffer.from(secp256k1.getPublicKey(Buffer.from(hex, 'hex'), true)).toString('hex') : null;
  const point = Buffer.concat([Buffer.of(4), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  const fromJwkPublic = Buffer.from(secp256k1.Point.fromBytes(point).toBytes(true)).toString('hex');
  const fromJwkPrivate = Buffer.from(secp256k1.getPublicKey(Buffer.from(jwk.d, 'base64url'), true)).toString('hex');
  return {
    hexMatches: fromHex === claim.public_key,
    jwkMatches:
      jwk.kty === 'EC' &&
      jwk.crv === 'secp256k1' &&
      fromJwkPublic === claim.public_key &&
      fromJwkPrivate === claim.public_key,
    claimId: text.includes(claim.claim_id),
    address: text.includes(claim.address),
  };
}

// The beta's Gateway key as a wallet here, to write its channel. Its writes
// stayed on its node: nothing is dispatched.
function gatewayWallet({ address, jwk }) {
  const signer = new ArweaveSigner(jwk);
  const provider = {
    connect: async () => {},
    getActiveAddress: async () => address,
    getActivePublicKey: async () => jwk.n,
    async signDataItem({ data, tags }) {
      const item = createData(Buffer.from(data), signer, { tags });
      await item.sign(signer);
      return new Uint8Array(item.getRaw());
    },
    dispatch: async () => ({ id: b64url(randomBytes(32)), type: 'BUNDLED' }),
    decrypt: async () => {
      throw new Error('The beta channel needs no decrypt.');
    },
    events: { on() {} },
  };
  return { flavor: 'permaweb', address, provider };
}

function briefWindow({ at, kind, states, shown, closedAfterMs, answered, error }) {
  return {
    at: new Date(at).toISOString(),
    kind,
    states,
    shown: shown?.replace(/\s+/g, ' ').slice(0, 300),
    closedAfterMs,
    answered,
    ...(error && { error }),
  };
}

// Every window the browser opens. A wallet approval is answered as a user
// would: a new user's "Add a wallet" sets one up (a new key, imported), an
// unlock gets the password, a connect or a key import is approved.
function watchWindows(context, { password, shot, prefix }) {
  const log = [];
  context.on('page', async (page) => {
    const entry = { at: Date.now(), url: page.url(), kind: 'window', states: [] };
    log.push(entry);
    if (!W.isApprovalWindow(page)) return;
    entry.kind = 'approval';
    const index = log.length;
    const closed = page.waitForEvent('close', { timeout: 300_000 }).then(
      () => (entry.closedAfterMs = Date.now() - entry.at),
      () => {}
    );
    const visible = (locator) => locator.isVisible().catch(() => false);
    const button = (name) => page.getByRole('button', { name, exact: true });
    try {
      for (let i = 0; i < 1500 && !page.isClosed(); i++) {
        let state = null;
        if (await visible(button('Add a wallet'))) state = 'add-wallet';
        else if ((await visible(button('I already have a wallet'))) || (await visible(button('Open file'))))
          state = 'set-up';
        else if (await visible(page.getByRole('textbox', { name: 'Password', exact: true }))) state = 'unlock';
        else if (await visible(button('Connect'))) state = 'connect';
        else if (await visible(button('Approve'))) state = 'approve';
        // The text once the window asks: read before its buttons, it can be empty.
        const text = await page
          .locator('body')
          .innerText({ timeout: 500 })
          .catch(() => '');
        if (!state && /Request unavailable/.test(text)) state = 'unavailable';
        if (state === 'approve' && /Import key/.test(text)) state = 'import';
        if (!state || !text.trim() || state === entry.states.at(-1)) {
          await delay(100);
          continue;
        }
        entry.states.push(state);
        if (state !== 'unlock' && state !== 'set-up') entry.kind = state;
        entry.shown = text.slice(0, 800);
        await page.screenshot({ path: shot(`${prefix}window-${index}-${state}`) }).catch(() => {});
        if (state === 'unavailable') {
          await button('Close').click();
          entry.answered = 'Close';
        } else if (state === 'add-wallet') await button('Add a wallet').click();
        else if (state === 'set-up') await importNewKey(page, password);
        else if (state === 'unlock') {
          await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
          await page
            .getByRole('button', { name: /^(Unlock|Continue)/ })
            .first()
            .click();
        } else if (state === 'connect') {
          await button('Connect').click();
          entry.answered = 'connect';
        } else {
          const safe = state === 'import' || !/AR amount|Send transaction/.test(text);
          await button(safe ? 'Approve' : 'Reject').click();
          entry.answered = safe ? state : 'Reject';
        }
      }
      await closed;
      // A window that closed before it asked anything.
      if (!entry.states.length) entry.kind = 'flash';
    } catch (error) {
      if (!page.isClosed()) entry.error = error.message;
    }
  });
  return { log };
}

// A new user's account in the wallet's window: a new key, imported with a password.
async function importNewKey(page, password) {
  const openFile = page.getByRole('button', { name: 'Open file', exact: true });
  if (!(await openFile.isVisible()))
    await page.getByRole('button', { name: 'I already have a wallet', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await openFile.click();
  await (
    await chooser
  ).setFiles({
    name: 'keyfile.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(W.generateRsaKeyfile())),
  });
  await page.getByRole('button', { name: 'Password', exact: true }).click();
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
  await page.getByRole('textbox', { name: 'Repeat password', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).waitFor({ state: 'hidden', timeout: 60_000 });
}

// Every request the browser makes, with its source: the page or the wallet.
// Storing POSTs keep their body; nothing else does.
function traceNetwork(context) {
  const log = [];
  const entries = new WeakMap();
  context.on('request', (request) => {
    let origin = '';
    try {
      // A navigation belongs to the document it loads.
      const from = new URL(
        request.serviceWorker()?.url() ?? (request.isNavigationRequest() ? request.url() : request.frame().url())
      );
      origin = `${from.protocol}//${from.host}`;
    } catch {
      origin = '';
    }
    const entry = {
      at: Date.now(),
      method: request.method(),
      url: request.url(),
      resourceType: request.resourceType(),
      source: origin === BASE ? 'page' : origin ? 'wallet' : 'unknown',
      from: origin,
    };
    if (request.method() === 'POST' && request.url().startsWith(BASE + STORE_ITEM_PATH))
      entry.body = request.postDataBuffer();
    // What the wallet asked a host off the machine, to name it.
    else if (
      !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(request.url()).hostname) &&
      origin !== BASE &&
      request.postData()
    )
      entry.asked = request.postData().slice(0, 200);
    entries.set(request, entry);
    log.push(entry);
  });
  const finish = async (request, failure) => {
    const entry = entries.get(request);
    if (!entry) return;
    if (failure) entry.failure = failure;
    const response = await request.response().catch(() => null);
    if (response) entry.status = response.status();
  };
  context.on('requestfinished', (request) => finish(request));
  context.on('requestfailed', (request) => finish(request, request.failure()?.errorText));
  return { log };
}

function countBy(list, key) {
  const counts = {};
  for (const item of list) counts[key(item)] = (counts[key(item)] || 0) + 1;
  return counts;
}
