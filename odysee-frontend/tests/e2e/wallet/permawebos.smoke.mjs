// node tests/e2e/wallet/permawebos.smoke.mjs [--only=extension|web] [--headed] [--check-dev-server]
//
// Drives the real PermawebOS wallet, the unpacked extension and the hosted
// web wallet, from a plain local page, and checks what reaches a local
// bundler and gateway. Evidence goes to $WALLET_E2E_EVIDENCE/<timestamp>/
// (default test-results/wallet-e2e/<timestamp>/). See README.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Arweave from 'arweave';
import * as W from './permawebos.mjs';

const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
const headless = !process.argv.includes('--headed');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.resolve(
  process.env.WALLET_E2E_EVIDENCE || path.join(import.meta.dirname, '../../../test-results/wallet-e2e'),
  stamp
);
mkdirSync(out, { recursive: true });
console.log(out);

const PASSWORD = 'harness-' + randomBytes(9).toString('base64url');
const APP_NAME = 'Harness';
const PERMISSIONS = [
  'ACCESS_ADDRESS',
  'ACCESS_PUBLIC_KEY',
  'ACCESS_ALL_ADDRESSES',
  'SIGN_TRANSACTION',
  'DISPATCH',
  'ENCRYPT',
  'DECRYPT',
  'SIGNATURE',
];
const TAGS = [
  { name: 'App-Name', value: 'PermawebOS-Harness' },
  { name: 'Content-Type', value: 'text/plain' },
];
const vector = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures/ecies-secp256k1-vector.json'), 'utf8'));
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const bytes = (value) => ({ $bytes: b64url(value) });
const fromBytes = (value) => Buffer.from(value.$bytes, 'base64url');
const sameTags = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const summary = {
  startedAt: new Date().toISOString(),
  headless,
  permawebos: {
    dir: W.PERMAWEBOS_DIR,
    commit: execFileSync('git', ['-C', W.PERMAWEBOS_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    extensionVersion: JSON.parse(readFileSync(path.join(W.EXTENSION_DIR, 'manifest.json'), 'utf8')).version,
  },
  ports: W.PORTS,
  findings: [],
  observations: [],
  modes: {},
};
const save = () => writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
const cleanups = [];
const temp = mkdtempSync(path.join(tmpdir(), 'permawebos-e2e-'));
cleanups.push(async () => rmSync(temp, { recursive: true, force: true }));

async function stopAll() {
  while (cleanups.length)
    await cleanups
      .pop()()
      .catch((error) => console.error('cleanup:', error.message));
}
process.once('SIGINT', () => stopAll().then(() => process.exit(130)));

const bundler = await W.startBundlerSink();
cleanups.push(bundler.stop);
const gateway = await W.startGatewaySink();
cleanups.push(gateway.stop);
const client = await W.startClientServer();
cleanups.push(client.stop);

if (process.argv.includes('--check-dev-server')) {
  // `npm run dev:web` as the hosted wallet: its approval page's script.
  const probe = await W.probeDevServerApproval();
  summary.devServerApproval = probe;
  if (probe.script.status !== 200) {
    summary.findings.push({
      title: 'The hosted wallet dev server cannot serve its approval window',
      behaviour: `GET ${probe.script.url} (the module script of /html/approval.html) returns ${probe.script.status}`,
      source:
        'platforms/web/common/html/approval.html:15 loads ../../extension/apps/approval/main.tsx, above the dev root platforms/web/common',
    });
  }
}

for (const mode of only ? [only] : ['extension', 'web']) {
  summary.modes[mode] = await runMode(mode).catch((error) => ({ error: error.stack }));
  save();
}
summary.sinks = {
  bundler: bundler.requests,
  gateway: gateway.requests,
};
summary.finishedAt = new Date().toISOString();
save();
await stopAll();

const failed = Object.entries(summary.modes).flatMap(([mode, result]) =>
  result.error
    ? [`${mode}: ${result.error.split('\n')[0]}`]
    : result.steps.filter((step) => !step.pass).map((step) => `${mode} ${step.step}: ${step.error}`)
);
for (const finding of summary.findings) console.log(`finding (${finding.mode || 'hosted wallet'}): ${finding.title}`);
for (const observation of summary.observations) console.log(`observation (${observation.mode}): ${observation.title}`);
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
  const keyfile = W.generateRsaKeyfile();
  const rsa = { address: W.rsaAddress(keyfile.n), publicKey: keyfile.n };
  result.rsaAddress = rsa.address;

  let context;
  let walletPage;
  let page;
  if (mode === 'extension') {
    const launched = await W.launchExtension({ profileDir: path.join(temp, 'extension'), headless });
    context = launched.context;
    result.offLoopback = launched.offLoopback;
    result.extensionId = launched.extensionId;
    cleanups.push(() => context.close());
    walletPage = await context.newPage();
    await walletPage.goto(`chrome-extension://${launched.extensionId}/index.html`);
  } else {
    const build = await W.buildHostedWallet({ outDir: path.join(temp, 'hosted-wallet') });
    const hosted = await W.startHostedWallet({ dir: build });
    cleanups.push(hosted.stop);
    const launched = await W.launchBrowser({ profileDir: path.join(temp, 'web'), headless });
    context = launched.context;
    result.offLoopback = launched.offLoopback;
    cleanups.push(() => context.close());
  }
  result.chromium = context.browser()?.version();
  const watch = W.watchPages(context);

  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const query =
    mode === 'web' ? `?wallet=web&wallet-url=${encodeURIComponent(W.WALLET_ORIGIN + '/')}` : '?wallet=extension';
  await page.goto(W.CLIENT_ORIGIN + '/' + query);
  await page.waitForFunction(() => /^Wallet/.test(document.getElementById('mode').textContent));

  if (mode === 'web') {
    // The embedded wallet hands key management to its own top-level window.
    const frame = page.frameLocator('iframe');
    await frame.getByRole('button', { name: 'I already have a wallet' }).click();
    walletPage = await W.waitForPage(context, (candidate) => candidate.url().startsWith(W.WALLET_ORIGIN));
    result.walletWindow = walletPage.url();
  }

  result.setup = await W.setUpWallet(walletPage, {
    password: PASSWORD,
    keyfile,
    bundlerUrl: W.BUNDLER_URL,
    gatewayUrl: W.GATEWAY_URL,
    screenshots: { home: shot('setup-home'), network: shot('setup-network'), signing: shot('setup-signing') },
  });
  if (mode === 'web') {
    await walletPage.close();
    // The embedded wallet's own screen: before and after it has focus.
    const frame = page.frameLocator('iframe');
    const home = () => frame.getByRole('heading', { name: "What's new" }).isVisible();
    await delay(1000);
    await page.screenshot({ path: shot('setup-client') });
    result.embeddedScreen = { afterSetup: (await home()) ? 'home' : 'welcome' };
    await frame.getByRole('heading', { level: 1 }).first().click();
    await delay(1500);
    result.embeddedScreen.afterClick = (await home()) ? 'home' : 'welcome';
    // Headless Chromium sends the frame no focus event when the wallet's
    // window closes. This is the event its screen listens for.
    await page.frames()[1].evaluate(() => window.dispatchEvent(new Event('focus')));
    await delay(1500);
    result.embeddedScreen.afterFocusEvent = (await home()) ? 'home' : 'welcome';
    await page.screenshot({ path: shot('setup-client-after-focus') });
  } else {
    await page.screenshot({ path: shot('setup-client') });
  }

  const queue = (call) => page.evaluate((value) => window.harness.queue(value), call);
  const outcome = (index, timeout = 120_000) =>
    page
      .waitForFunction((i) => window.harness.results[i] !== undefined, index, { timeout })
      .then(() => page.evaluate((i) => window.harness.results[i], index));
  const read = (method, ...args) => page.evaluate(([m, a]) => window.harness.call(m, ...a), [method, args]);
  const answered = new WeakSet();

  // Waits for call `index` to settle. Each approval window the wallet opens
  // meanwhile is answered with `action`, or noted if it closes by itself.
  async function settle(index, mark, { action = 'Approve', screenshot, timeout = 15_000 } = {}) {
    const settled = outcome(index);
    const approvals = [];
    for (;;) {
      const next = await Promise.race([
        settled.then(() => null),
        W.waitForPage(context, (candidate) => W.isApprovalWindow(candidate) && !answered.has(candidate), timeout).catch(
          () => null
        ),
      ]);
      if (!next) break;
      answered.add(next);
      const first = !approvals.some((approval) => approval.answered);
      approvals.push(
        await W.answerApproval(next, { action, password: PASSWORD, screenshot: first ? screenshot : undefined })
      );
    }
    const value = await settled;
    await delay(750);
    const approval = approvals.find((candidate) => candidate.answered);
    return { ...value, approval, asked: Boolean(approval), approvals, windows: watch.since(mark) };
  }
  // The hosted wallet takes at most 10 requests a minute that come with a
  // window (applicationConfiguration.webWallet). This run makes more than a
  // user would, so one refused that way is made again after a minute.
  result.rateLimited = [];
  async function paced(start, call, options) {
    for (let attempt = 0; ; attempt++) {
      const mark = watch.mark();
      const r = await settle(await start(), mark, options);
      if (r.error?.code !== 'rate-limit' || attempt > 0) return r;
      result.rateLimited.push({ method: call.method, at: new Date().toISOString() });
      await delay(61_000);
    }
  }
  // A wallet call from a click on the page, as an app makes one.
  const walletCall = (call, options) =>
    paced(
      async () => {
        const index = await queue(call);
        await page.click('#run');
        return index;
      },
      call,
      options
    );
  // The same call from a timer, with no user gesture behind it: a page doing
  // it on load, say. A window it needs is refused by the popup blocker.
  const timerCall = (call, options) =>
    paced(() => page.evaluate(([value, ms]) => window.harness.later(value, ms), [call, 6000]), call, {
      action: 'Reject',
      ...options,
    });
  const brief = ({ ok, value, error, asked, windows }) => ({
    ok,
    ...(value?.address ? { address: value.address } : {}),
    ...(error ? { error: error.code || error.message } : {}),
    asked,
    windows,
  });

  async function step(id, title, run) {
    const entry = { step: id, title };
    const started = Date.now();
    try {
      Object.assign(entry, await run(entry));
      entry.pass = true;
    } catch (error) {
      entry.pass = false;
      entry.error = error.message;
      await page.screenshot({ path: shot(id + '-failure') }).catch(() => {});
    }
    entry.ms = Date.now() - started;
    result.steps.push(entry);
    console.log(`${entry.pass ? 'pass' : 'FAIL'} ${mode} ${id} ${title}${entry.pass ? '' : ': ' + entry.error}`);
    return entry;
  }

  // a. Connect, approved once.
  await step('a', 'connect is approved once in the wallet window', async () => {
    const r = await walletCall(
      { method: 'connect', args: [PERMISSIONS, { name: APP_NAME }, W.GATEWAY] },
      { action: 'Connect', screenshot: shot('a-connect-approval') }
    );
    assert.ok(r.ok, JSON.stringify(r.error));
    assert.equal(r.approvals.length, 1, 'connect did not ask exactly once');
    assert.ok(r.approval.shown.includes(W.CLIENT_ORIGIN), 'The approval does not show the origin');
    assert.match(r.approval.shown, /Connect to Harness/);
    assert.ok(r.approval.identifiers.includes(rsa.address), 'The approval does not show the wallet');
    const address = await read('getActiveAddress');
    const publicKey = await read('getActivePublicKey');
    const permissions = await read('getPermissions');
    assert.equal(address, rsa.address);
    assert.equal(publicKey, rsa.publicKey);
    for (const permission of PERMISSIONS) assert.ok(permissions.includes(permission), permission);
    await page.screenshot({ path: shot('a-connected-client') });
    return { address, approvalWindow: r.approval.url, windows: r.windows, permissions };
  });

  // b. signDataItem and batchSignDataItem without a window.
  const signed = [];
  await step('b', 'signDataItem and batchSignDataItem sign without a window', async () => {
    const one = await walletCall({
      method: 'signDataItem',
      args: [{ data: bytes(Buffer.from(`one item ${stamp}`)), tags: TAGS }],
    });
    assert.ok(one.ok, JSON.stringify(one.error));
    assert.deepEqual(one.windows, [], 'signDataItem opened a window');
    await page.screenshot({ path: shot('b-signDataItem-client') });
    const batch = await walletCall({
      method: 'batchSignDataItem',
      args: [
        [
          { data: bytes(Buffer.from(`batch item 1 ${stamp}`)), tags: TAGS },
          { data: bytes(Buffer.from(`batch item 2 ${stamp}`)), tags: TAGS },
        ],
      ],
    });
    assert.ok(batch.ok, JSON.stringify(batch.error));
    assert.deepEqual(batch.windows, [], 'batchSignDataItem opened a window');
    assert.equal(batch.value.length, 2);
    const items = [];
    for (const [index, raw] of [one.value, ...batch.value].map(fromBytes).entries()) {
      const item = await W.verifyItem(raw);
      assert.ok(item.valid, `item ${index} does not verify`);
      assert.equal(item.type, 1);
      assert.equal(item.owner, rsa.publicKey);
      assert.equal(item.ownerAddress, rsa.address);
      assert.ok(sameTags(item.tags, TAGS));
      writeFileSync(path.join(dir, `b-item-${index}.ans104`), raw);
      items.push({ id: item.id, owner: item.ownerAddress, bytes: raw.length });
      if (index > 0) signed.push(raw);
    }
    assert.equal(new Set(items.map(({ id }) => id)).size, 3);
    return { items };
  });

  // c. dispatch of an arweave-js transaction holding a 2-item bundle.
  await step('c', 'dispatch sends a nested bundle to the bundler as one data item, without a window', async () => {
    assert.equal(signed.length, 2, 'Step b made no items');
    const bundle = W.bundleItems(signed);
    const innerIds = await Promise.all(signed.map(async (raw) => (await W.verifyItem(raw)).id));
    const tags = [{ name: 'Bundle-Format', value: 'binary' }, { name: 'Bundle-Version', value: '2.0.0' }, TAGS[0]];
    const before = bundler.uploads.length;
    const requestsBefore = bundler.requests.length;
    const r = await walletCall({ method: 'dispatch', tx: { data: b64url(bundle), tags, gateway: W.GATEWAY } });
    assert.ok(r.ok, JSON.stringify(r.error));
    assert.deepEqual(r.windows, [], 'dispatch opened a window');
    assert.equal(r.value.type, 'BUNDLED');
    const uploads = bundler.uploads.slice(before);
    assert.equal(uploads.length, 1, `The bundler received ${uploads.length} items`);
    const [upload] = uploads;
    assert.equal(upload.id, r.value.id);
    // The wallet asked whether the bundler is a HyperBEAM node, was told no,
    // and posted to the ANS-104 upload route.
    const route = bundler.requests.slice(requestsBefore).filter(({ method }) => method !== 'OPTIONS');
    assert.ok(
      route.some(({ path: at }) => at === '/~meta@1.0/info/address'),
      JSON.stringify(route)
    );
    assert.equal(upload.path, '/v1/tx');
    assert.equal(upload.contentType, 'application/octet-stream');
    writeFileSync(path.join(dir, 'c-dispatched.ans104'), upload.body);
    const item = await W.verifyItem(upload.body);
    assert.ok(item.valid, 'The dispatched item does not verify');
    assert.equal(item.owner, rsa.publicKey);
    assert.ok(sameTags(item.tags, tags), JSON.stringify(item.tags));
    assert.ok(Buffer.from(item.data).equals(bundle), 'The item data is not the bundle');
    const inner = W.unbundleItems(item.data);
    assert.deepEqual(
      inner.map(({ id }) => id),
      innerIds
    );
    for (const [index, { bytes: raw }] of inner.entries()) {
      assert.ok(Buffer.from(raw).equals(signed[index]));
      assert.ok((await W.verifyItem(raw)).valid);
    }
    return {
      result: r.value,
      bundlerRequests: route.map(({ method, path: at }) => `${method} ${at}`),
      upload: { path: upload.path, contentType: upload.contentType, id: upload.id },
      innerIds,
    };
  });

  // d. importKey of a secp256k1 key, as a JWK: asked once, then held. Its `0x`
  // hex is no key the wallet takes.
  const secp = W.generateSecp256k1Key();
  const secpName = 'Harness secp256k1';
  result.secp256k1Address = secp.address;
  await step(
    'd',
    'importKey asks in the wallet window and makes the key active; importing it again does not ask; 0x hex is refused',
    async (entry) => {
      entry.hex = brief(await walletCall({ method: 'importKey', args: [secp.hex, { name: secpName }] }));
      assert.equal(entry.hex.ok, false, 'importKey took the 0x hex form');
      const r = await walletCall(
        { method: 'importKey', args: [secp.jwk, { name: secpName }] },
        { screenshot: shot('d-importKey-approval') }
      );
      assert.ok(r.ok, JSON.stringify(r.error));
      assert.ok(r.asked, 'importKey did not ask');
      assert.ok(r.approval.shown.includes(W.CLIENT_ORIGIN), 'The approval does not show the origin');
      assert.ok(r.approval.shown.includes(secpName), 'The approval does not show the name');
      assert.ok(r.approval.identifiers.includes(secp.address), 'The approval does not show the address');
      assert.equal(r.value.address, secp.address);
      assert.equal(await read('getActiveAddress'), secp.address);
      assert.equal(await read('getActivePublicKey'), secp.publicKey);
      entry.imported = { address: r.value.address, approvalWindow: r.approval.url };

      // The first signature after the account changed, as a page makes it
      // with no click behind it, then from a click.
      entry.signWithoutGesture = brief(
        await timerCall({ method: 'signDataItem', args: [{ data: bytes(Buffer.from(`timer ${stamp}`)), tags: TAGS }] })
      );
      const one = await walletCall({
        method: 'signDataItem',
        args: [{ data: bytes(Buffer.from(`secp item ${stamp}`)), tags: TAGS }],
      });
      assert.ok(one.ok, JSON.stringify(one.error));
      assert.ok(!one.asked, 'signDataItem asked');
      entry.signFromClick = brief(one);
      const raw = fromBytes(one.value);
      writeFileSync(path.join(dir, 'd-secp256k1-item.ans104'), raw);
      const item = await W.verifyItem(raw);
      assert.equal(item.type, 3);
      assert.ok(item.valid, 'The type-3 item does not verify');
      assert.equal(item.compressedOwner, secp.publicKey);
      entry.item = { id: item.id, type: item.type, owner: item.compressedOwner };

      // A key the wallet holds: no approval, and it becomes (or stays) active.
      const held = {};
      held.again = brief(await walletCall({ method: 'importKey', args: [secp.jwk, { name: secpName }] }));
      held.againActive = await read('getActiveAddress');
      held.againWithoutGesture = brief(await timerCall({ method: 'importKey', args: [secp.jwk, { name: secpName }] }));
      held.rsa = brief(await walletCall({ method: 'importKey', args: [JSON.stringify(keyfile)] }));
      held.rsaActive = await read('getActiveAddress');
      held.secp = brief(await walletCall({ method: 'importKey', args: [secp.jwk, { name: secpName }] }));
      held.secpActive = await read('getActiveAddress');
      entry.held = held;
      for (const key of ['again', 'rsa', 'secp']) {
        assert.ok(held[key].ok, `${key}: ${held[key].error}`);
        assert.ok(!held[key].asked, `${key}: importing a held key asked`);
      }
      assert.equal(held.again.address, secp.address);
      assert.equal(held.againActive, secp.address, 'Importing the held key again did not keep it active');
      assert.equal(held.rsa.address, rsa.address);
      assert.equal(held.rsaActive, rsa.address, 'Importing the held RSA key did not make it active');
      assert.equal(held.secpActive, secp.address, 'Importing the held secp256k1 key did not make it active');
      for (const key of ['again', 'rsa', 'secp']) assert.deepEqual(held[key].windows, [], `${key}: a window opened`);
    }
  );

  // e. encrypt and decrypt: ECIES-secp256k1, the fixed vector, RSA-OAEP.
  await step('e', 'encrypt/decrypt round trip: ECIES-secp256k1, its fixed vector, and RSA-OAEP', async (entry) => {
    const ecies = (label) => ({ name: 'ECIES-secp256k1', label });
    const calls = [];
    const call = async (value, options) => {
      const r = await walletCall(value, options);
      calls.push({ method: value.method, ...brief(r) });
      assert.ok(r.ok, `${value.method}: ${JSON.stringify(r.error)}`);
      return fromBytes(r.value);
    };
    entry.calls = calls;
    if ((await read('getActiveAddress')) !== secp.address) {
      await walletCall({ method: 'importKey', args: [secp.jwk, { name: secpName }] });
    }
    assert.equal(await read('getActiveAddress'), secp.address);
    const plain = randomBytes(48);
    const sealed = await call({ method: 'encrypt', args: [bytes(plain), ecies('harness')] });
    // Opened here with the key alone, by the scheme in the integration guide.
    assert.ok((await W.eciesDecrypt(secp.secret, sealed, 'harness')).equals(plain), 'Not ECIES to the active key');
    assert.ok((await call({ method: 'decrypt', args: [bytes(sealed), ecies('harness')] })).equals(plain));
    const outside = randomBytes(40);
    const sealedOutside = await W.eciesEncrypt(secp.publicKey, outside, 'harness');
    assert.ok((await call({ method: 'decrypt', args: [bytes(sealedOutside), ecies('harness')] })).equals(outside));
    const wrongLabel = await walletCall({ method: 'decrypt', args: [bytes(sealedOutside), ecies('other')] });
    assert.equal(wrongLabel.ok, false, 'A wrong label decrypted');
    entry.wrongLabel = wrongLabel.error?.message;

    const vectorAddress = W.secp256k1Address(vector.publicKeyB64url);
    const imported = await walletCall(
      {
        method: 'importKey',
        args: [W.secp256k1Jwk(Buffer.from(vector.privateKeyHex, 'hex')), { name: 'ECIES vector' }],
      },
      { screenshot: shot('e-vector-importKey-approval') }
    );
    assert.ok(imported.ok, JSON.stringify(imported.error));
    assert.ok(imported.approval?.identifiers.includes(vectorAddress), 'The vector key import did not ask');
    assert.equal(imported.value.address, vectorAddress);
    assert.equal(await read('getActivePublicKey'), vector.publicKeyB64url);
    const vectorPlain = await call({
      method: 'decrypt',
      args: [bytes(Buffer.from(vector.ciphertextB64url, 'base64url')), ecies(vector.label)],
    });
    assert.equal(vectorPlain.toString('hex'), vector.plaintextHex);
    entry.vector = { address: vectorAddress, plaintext: 'matches' };

    const toRsa = await walletCall({ method: 'importKey', args: [JSON.stringify(keyfile)] });
    assert.ok(toRsa.ok, JSON.stringify(toRsa.error));
    assert.equal(await read('getActiveAddress'), rsa.address);
    const oaep = { name: 'RSA-OAEP', label: bytes(Buffer.from('harness')) };
    const rsaPlain = randomBytes(64);
    const rsaSealed = await call({ method: 'encrypt', args: [bytes(rsaPlain), oaep] });
    assert.ok((await W.rsaOaepDecrypt(keyfile, rsaSealed, 'harness')).equals(rsaPlain), 'Not RSA-OAEP with the label');
    assert.ok((await call({ method: 'decrypt', args: [bytes(rsaSealed), oaep] })).equals(rsaPlain));
    const rsaOutside = randomBytes(32);
    const rsaOutsideSealed = await W.rsaOaepEncrypt(keyfile, rsaOutside, 'harness');
    assert.ok((await call({ method: 'decrypt', args: [bytes(rsaOutsideSealed), oaep] })).equals(rsaOutside));
  });

  // f. A transfer is never bundled.
  await step(
    'f',
    'a transfer-shaped dispatch never reaches the bundler, and follows the transfer settings',
    async (entry) => {
      if ((await read('getActiveAddress')) !== rsa.address) {
        await walletCall({ method: 'importKey', args: [JSON.stringify(keyfile)] });
      }
      assert.equal(await read('getActiveAddress'), rsa.address);
      const target = b64url(randomBytes(32));
      const cases = {};
      for (const [name, quantity] of [
        ['within-auto-sign-budget', '1000'],
        // 2 AR, over the 1 AR a day that auto-sign allows by default.
        ['over-auto-sign-budget', '2000000000000'],
      ]) {
        const bundlerBefore = bundler.uploads.length;
        const gatewayBefore = gateway.posts.length;
        const r = await walletCall(
          { method: 'dispatch', tx: { target, quantity, gateway: W.GATEWAY } },
          { action: 'Reject', screenshot: shot(`f-${name}-approval`) }
        );
        const posted = gateway.posts.slice(gatewayBefore);
        const record = {
          quantity,
          ...brief(r),
          result: r.value,
          bundlerUploads: bundler.uploads.length - bundlerBefore,
          gatewayPosts: posted.length,
        };
        if (posted.length) {
          const tx = JSON.parse(posted[0].body);
          const arweave = Arweave.init({});
          record.gatewayTx = {
            id: tx.id,
            target: tx.target,
            quantity: tx.quantity,
            owner: W.rsaAddress(tx.owner),
            verifies: await arweave.transactions.verify(arweave.transactions.fromRaw(tx)),
          };
        }
        cases[name] = record;
        if (posted.length) writeFileSync(path.join(dir, `f-${name}-gateway-tx.json`), posted[0].body);
      }
      // The extension follows the user's transfer settings: with "Auto-sign
      // transfers" on, one within the daily limit goes without asking. The
      // embedded wallet asks for every spend.
      const settings = result.setup.signing;
      const autoSigns = mode === 'extension' && settings.autoSignTransfers === 'On';
      entry.transferSettings = { autoSignTransfers: settings.autoSignTransfers, dailyLimit: settings.dailyLimit };
      entry.target = target;
      entry.cases = cases;
      for (const [name, record] of Object.entries(cases)) {
        assert.equal(record.bundlerUploads, 0, `${name}: the transfer reached the bundler`);
      }
      const within = cases['within-auto-sign-budget'];
      if (autoSigns) {
        assert.ok(within.ok && !within.asked, `within-auto-sign-budget: ${JSON.stringify(brief(within))}`);
        assert.equal(within.gatewayPosts, 1, 'within-auto-sign-budget: not sent to the gateway');
      } else {
        assert.ok(within.asked, `within-auto-sign-budget: sent without asking (${within.gatewayPosts} POST /tx)`);
      }
      const over = cases['over-auto-sign-budget'];
      assert.ok(over.asked, `over-auto-sign-budget: sent without asking (${over.gatewayPosts} POST /tx)`);
      for (const [name, record] of Object.entries(cases)) {
        if (record.asked) assert.equal(record.gatewayPosts, 0, `${name}: rejected, yet sent`);
      }
    }
  );

  result.pages = context.pages().map((candidate) => candidate.url());
  await page.screenshot({ path: shot('end-client') });
  noteFindings(mode, result);
  return result;
}

// What a run saw that the wallet's description says should not happen.
function noteFindings(mode, result) {
  const d = result.steps.find(({ step }) => step === 'd');
  const e = result.steps.find(({ step }) => step === 'e');
  const add = (finding) => summary.findings.push({ mode, ...finding });
  if (d?.held && (d.held.again.windows.length || !d.held.againWithoutGesture.ok)) {
    add({
      title: 'importKey of a key the wallet already holds opens a window, and fails without a user gesture',
      behaviour:
        `From a click: ${d.held.again.windows.length} window(s) opened and closed without asking; ` +
        `from a timer: ${JSON.stringify(d.held.againWithoutGesture)}`,
      source:
        'platforms/web/package/src/client.ts:59-69 (importKey is a top-level approval method), :324-329 (isAutomatic never covers it), :576-584 (send opens the window before the wallet is asked)',
    });
  }
  const decryptWindows = (e?.calls || []).filter(({ method, windows }) => method === 'decrypt' && windows.length);
  if (
    d?.signFromClick?.windows.length ||
    (d?.signWithoutGesture && !d.signWithoutGesture.ok) ||
    decryptWindows.length
  ) {
    add({
      title: 'After the active account changes, the next signature or decryption opens a window',
      behaviour:
        `After importKey: signDataItem from a click opened ${d?.signFromClick?.windows.length ?? '?'} window(s) that closed without asking; ` +
        `from a timer: ${JSON.stringify(d?.signWithoutGesture)}; decrypt calls that opened a window: ${decryptWindows.length}`,
      source:
        "platforms/web/package/src/client.ts:287-292 (an 'activeAddress' event clears automaticSigning and automaticDecryption), :558-559 and :576-584 (the next call then opens a window first)",
    });
  }
  if (result.embeddedScreen?.afterSetup === 'welcome') {
    summary.observations.push({
      mode,
      title: 'Headless: the embedded wallet shows its welcome screen after the wallet is set up in its window',
      behaviour: `After setup: ${result.embeddedScreen.afterSetup}; after a click in it: ${result.embeddedScreen.afterClick}; after a window focus event: ${result.embeddedScreen.afterFocusEvent}. Not checked in a headed browser, which may send the frame that focus event when the wallet window closes.`,
      source:
        'platforms/web/common/views/Popup/Popup.tsx:1045-1082 (state is read again only on focus or visibilitychange); the import runs in the proxied runtime (core/api/runtime/backgroundRuntimeAdapter.ts:1972-1976), which tells the iframe screen nothing',
    });
  }
  if (result.rateLimited?.length) {
    summary.observations.push({
      mode,
      title: 'The hosted wallet refused requests over its rate limit; the run waited a minute and made them again',
      behaviour: JSON.stringify(result.rateLimited),
      source:
        'core/helpers/config.ts:208-209 (60 requests, 10 with a window, a minute); platforms/web/common/api/wallet/webWalletHostAdapter.ts:236-255',
    });
  }
  const blocked = {};
  for (const { url } of result.offLoopback || []) blocked[new URL(url).host] = (blocked[new URL(url).host] || 0) + 1;
  result.offLoopbackHosts = blocked;
}
