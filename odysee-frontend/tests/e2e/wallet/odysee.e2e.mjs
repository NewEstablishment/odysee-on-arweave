// node tests/e2e/wallet/odysee.e2e.mjs --page=<manifest URL> [--only=extension|web] [--headed]
//
// The real PermawebOS wallet, as the unpacked extension and as the hosted web
// wallet embedded in the page, against the Odysee page served by a node:
// load and play, sign up, the page's writes, unlocking after a reload, two
// video uploads, and the network trace. The wallet's bundler and gateway are
// local sinks. Evidence goes to
// $ODYSEE_E2E_EVIDENCE/<timestamp>/{extension,web}/ (default
// test-results/odysee-e2e/). See README.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { STORE_ITEM_PATH, STORE_VIDEO_PATH } from '../../../ui/util/nativeWrite.mjs';
import * as W from './permawebos.mjs';

const argument = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const PAGE = new URL(argument('page') || process.env.ODYSEE_PAGE_URL || '');
assert.match(PAGE.pathname, /^\/[A-Za-z0-9_-]{43}\/$/, 'Pass the page as --page=<node>/<manifest ID>/');
// The node the page reads and writes: its `hb-node`, or the node serving it.
const NODE = new URL(PAGE.searchParams.get('hb-node') || PAGE.origin).origin;
const only = argument('only');
const headless = !process.argv.includes('--headed');
// Step groups to run (1, 2 and 3 always run); `--no-video` plays nothing and
// loads no media, for a page whose host limits its load.
const steps = argument('steps')?.split(',');
const noVideo = process.argv.includes('--no-video');
// The home page hours the page may ask the node for (`--hours=499326,...`): asking for another would
// start its computation, so the browser refuses it, and the summary lists it.
const hours = argument('hours')?.split(',');
// A different site from the page, as the hosted wallet is in production.
// `--wallet` names a hosted wallet already serving the page's origin.
const WALLET_URL = argument('wallet') || `http://localhost:${W.PORTS.wallet}/`;
// A page on a public gateway, which serves it from the transaction's own
// subdomain: it reaches loopback (the node, the wallet, the sinks) only with
// Chrome's local network access.
const publicPage = !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(PAGE.hostname);
const pageHost = (host) => host === PAGE.hostname || host.endsWith('.' + PAGE.hostname);
const PAGE_ORIGINS = [
  PAGE.origin,
  ...(publicPage
    ? [`${PAGE.protocol}//${base32(Buffer.from(PAGE.pathname.slice(1, -1), 'base64url'))}.${PAGE.host}`]
    : []),
];
const SEARCH_TERM = 'bitcoin';
// Hosts that would take a write for Arweave: the wallet's own bundler is the
// local sink, so none of these may be asked anything.
const PUBLIC_UPLOAD_HOSTS = /(^|\.)(arweave\.net|ar-io\.net|ardrive\.io|irys\.xyz|bundlr\.network|g8way\.io)$/;
const FORBIDDEN_PATHS = /~relay@1\.0|~secret@1\.0|~message@1\.0\/commit/;
const LOCKED = 'Your wallet is locked. Unlock it to load your settings and private playlists.';

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.resolve(
  process.env.ODYSEE_E2E_EVIDENCE || path.join(import.meta.dirname, '../../../test-results/odysee-e2e'),
  stamp
);
mkdirSync(out, { recursive: true });
console.log(out);

const summary = {
  startedAt: new Date().toISOString(),
  page: PAGE.href,
  node: NODE,
  steps: steps ?? 'all',
  noVideo,
  hours: hours ?? 'any',
  homeHourAtStart: Math.floor(Date.now() / 3_600_000),
  headless,
  frontend: execFileSync('git', ['-C', import.meta.dirname, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  permawebos: execFileSync('git', ['-C', W.PERMAWEBOS_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  ports: { ...W.PORTS, walletUrl: WALLET_URL },
  findings: [],
  modes: {},
};
const save = () => writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
const cleanups = [];
const temp = mkdtempSync(path.join(tmpdir(), 'odysee-e2e-'));
cleanups.push(async () => rmSync(temp, { recursive: true, force: true }));
async function stopAll() {
  while (cleanups.length)
    await cleanups
      .pop()()
      .catch((error) => console.error('cleanup:', error.message));
}
process.once('SIGINT', () => stopAll().then(() => process.exit(130)));
// A stray rejection is recorded, not fatal: the run still stops what it started.
summary.unhandled = [];
process.on('unhandledRejection', (error) => {
  console.error('unhandled:', error?.message);
  summary.unhandled.push(String(error?.message ?? error));
});

// Test clips the page's splitter takes (H.264 and AAC-LC, a sync sample
// every 2 s or less, not fragmented): a typical 4 s one of about 500 KB, and
// a 30 s one of about 11 MB, several 2 MiB pieces. Noise keeps the long one
// at its bitrate.
const clips = {
  typical: path.join(temp, 'typical.mp4'),
  long: path.join(temp, 'long.mp4'),
};
const ffmpeg = ({ size, rate, seconds, noise, video, audio }, file) =>
  execFileSync('ffmpeg', [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}${noise ? ',noise=alls=24:allf=t' : ''}`],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'],
    ...['-t', String(seconds), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-profile:v', 'main'],
    ...['-g', String(rate * 2), '-keyint_min', String(rate * 2), '-sc_threshold', '0'],
    ...['-b:v', video, '-maxrate', video, '-bufsize', video, '-c:a', 'aac', '-b:a', audio, '-ac', '1'],
    ...['-movflags', '+faststart', file],
  ]);
const uploading = !noVideo && (!steps || steps.includes('4'));
if (uploading) {
  ffmpeg({ size: '640x360', rate: 24, seconds: 4, video: '900k', audio: '96k' }, clips.typical);
  ffmpeg({ size: '1280x720', rate: 24, seconds: 30, noise: true, video: '3000k', audio: '128k' }, clips.long);
}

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
summary.homeHourAtEnd = Math.floor(Date.now() / 3_600_000);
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
  const keyfile = W.generateRsaKeyfile();
  const account = W.rsaAddress(keyfile.n);
  result.account = account;

  // The browser, its request log, and every window it opens.
  let context, worker;
  if (mode === 'extension') {
    ({ context, worker } = await W.launchExtension({ profileDir: path.join(temp, mode), headless }));
  } else {
    if (!argument('wallet')) {
      hostedBuild ??= await W.buildHostedWallet({ outDir: path.join(temp, 'hosted-wallet'), clientOrigins: [NODE] });
      const hosted = await W.startHostedWallet({ dir: hostedBuild, clientOrigins: [NODE] });
      cleanups.push(hosted.stop);
    }
    ({ context } = await W.launchBrowser({ profileDir: path.join(temp, mode), headless }));
  }
  cleanups.push(() => context.close());
  if (publicPage) {
    for (const origin of PAGE_ORIGINS) await context.grantPermissions(['local-network-access'], { origin });
    // The page's own loads from its host pass the harness's guard
    // (`W.guardNetwork`); the wallet's stay blocked.
    await context.route(
      (address) => pageHost(address.hostname),
      (route) => {
        const request = route.request();
        let from = '';
        try {
          from = request.serviceWorker() ? '' : new URL(request.frame().url()).hostname;
        } catch {
          from = '';
        }
        return request.isNavigationRequest() || pageHost(from) ? route.continue() : route.fallback();
      }
    );
  }
  if (hours) {
    result.hoursRefused = [];
    await context.route(
      (address) => decodeURIComponent(address.href).includes('lua@5.3a'),
      (route) => {
        const hour = decodeURIComponent(route.request().url()).match(/hour\+integer=(\d+)/)?.[1];
        if (hours.includes(hour)) return route.fallback();
        result.hoursRefused.push(hour ?? '?');
        return route.abort('blockedbyclient');
      }
    );
  }
  // A public gateway that limits its load: its first 429 stops the run.
  if (publicPage)
    context.on('response', (response) => {
      if (response.status() !== 429 || !pageHost(new URL(response.url()).hostname)) return;
      summary.gatewayRefused = { at: new Date().toISOString(), url: response.url() };
      save();
      process.kill(process.pid, 'SIGINT');
    });
  if (noVideo)
    await context.route('**/*', (route) =>
      route.request().resourceType() === 'media' ? route.abort('blockedbyclient') : route.fallback()
    );
  const net = traceNetwork(context);
  // The page reports to the harness through its console: a call from the
  // page into the harness (exposeBinding) is answered by an evaluation that
  // counts as the user's activation.
  const credentials = [];
  result.walletMessages = [];
  result.activation = [];
  context.on('console', (message) => {
    const [, kind, json] = message.text().match(/^__harness:(\w+) (.*)$/s) ?? [];
    if (kind === 'wallet') result.walletMessages.push({ at: Date.now(), ...JSON.parse(json) });
    else if (kind === 'activation') result.activation.push({ at: Date.now(), ...JSON.parse(json) });
    else if (kind === 'credentials') credentials.push(JSON.parse(json));
  });
  await context.addInitScript(() => {
    const debug = console.debug.bind(console);
    const tell = (kind, value) => debug(`__harness:${kind} ${JSON.stringify(value)}`);
    // When the page has the user's activation, which lets the wallet open a
    // window, and every window it opens.
    if (window === top && navigator.userActivation) {
      let active = navigator.userActivation.isActive;
      tell('activation', { in: location.host, active, load: true });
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
    // The wallet's protocol: the web wallet's as its frame receives the calls
    // and the page the answers, the extension's page bridge in the page.
    // Method names, item counts and sizes, outcomes and hints, never the data.
    const types = {
      PERMAWEBOS_WEB_WALLET_REQUEST: 'REQUEST',
      PERMAWEBOS_WEB_WALLET_RESPONSE: 'RESPONSE',
      PERMAWEBOS_WEB_WALLET_CANCEL_REQUEST: 'CANCEL_REQUEST',
      PERMAWEB_CONNECT_API_CALL: 'REQUEST',
      PERMAWEB_CONNECT_API_RESPONSE: 'RESPONSE',
    };
    const bytes = (value) =>
      ArrayBuffer.isView(value) || value instanceof ArrayBuffer
        ? value.byteLength
        : typeof value === 'string'
          ? value.length
          : typeof value?.__permawebConnectType === 'string'
            ? Math.floor((value.data.length * 3) / 4)
            : 0;
    window.addEventListener('message', ({ data }) => {
      const type = types[data?.type];
      if (!type) return;
      const { id, method, args, error, automaticDecryption, automaticSigning, approvalChannelId } = data;
      const items = Array.isArray(args?.[0]) ? args[0] : args?.[0]?.data !== undefined ? [args[0]] : undefined;
      tell('wallet', {
        in: location.host,
        type,
        id,
        method,
        ...(items && { items: items.length, bytes: items.reduce((sum, item) => sum + bytes(item?.data), 0) }),
        error,
        automaticDecryption,
        automaticSigning,
        window: Boolean(approvalChannelId),
      });
    });
    // Records any request the page makes with its cookies.
    const report = (url) => tell('credentials', { frame: location.href, url: String(url) });
    const fetch = window.fetch;
    window.fetch = function (input, init) {
      if ((init?.credentials ?? (input instanceof Request ? input.credentials : '')) === 'include')
        report(input instanceof Request ? input.url : input);
      return fetch.apply(this, arguments);
    };
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      if (this.withCredentials) report('XMLHttpRequest');
      return send.apply(this, arguments);
    };
  });
  const windows = watchWindows(context, { password, shot });
  result.windows = windows.log;

  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  // Playwright's own calls into the page (locators, evaluate, screenshots)
  // count as the user's activation for 5 s, which would let the wallet open
  // windows that a page load alone may not. After a load the harness keeps
  // its hands off the page, reading it only through CDP, until the wallet has
  // been quiet for a while, as a user who is only looking would.
  const cdp = await context.newCDPSession(page);
  async function handsOff(quietMs = 8000) {
    await page.waitForLoadState('load');
    const end = Date.now() + 60_000;
    let [last, quiet] = [result.walletMessages.length, Date.now()];
    while (Date.now() - quiet < quietMs && Date.now() < end) {
      await delay(250);
      if (result.walletMessages.length !== last) [last, quiet] = [result.walletMessages.length, Date.now()];
    }
    const text = await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
    return String(text.result.value ?? '');
  }
  async function quietShot(name) {
    const { data } = await cdp.send('Page.captureScreenshot', {});
    writeFileSync(shot(name), Buffer.from(data, 'base64'));
  }
  // The locked wallet's banner, and what its Unlock opens.
  async function unlock(entry) {
    const before = mark();
    const banner = page.getByText(LOCKED);
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    entry.unlocked = await banner.waitFor({ state: 'hidden', timeout: 120_000 }).then(
      () => true,
      () => false
    );
    await delay(3000);
    entry.unlockWindows = windows.log
      .slice(before.windows)
      .map(({ kind, after, answered, closedAfterMs }) => ({ kind, after, answered, closedAfterMs }));
  }
  // The page's own errors, less the blocked off-machine loads.
  result.console = [];
  const noted = (text) =>
    !/ERR_BLOCKED_BY_CLIENT|Failed to load resource/.test(text) &&
    result.console.length < 200 &&
    result.console.push({ at: Date.now(), text: text.slice(0, 400) });
  page.on('console', (message) => message.type() === 'error' && noted(message.text()));
  page.on('pageerror', (error) => noted('pageerror: ' + error.message));
  const mark = () => ({
    at: Date.now(),
    net: net.log.length,
    uploads: bundler.uploads.length,
    windows: windows.log.length,
  });

  const walletRequests = (since) =>
    result.walletMessages.filter(({ type, at }) => type === 'REQUEST' && at >= since).length;
  // Each signing call since a mark: its items and bytes, and how long the
  // wallet took to answer.
  const signingSince = ({ at: since }) =>
    result.walletMessages
      .filter(({ type, method, at }) => type === 'REQUEST' && at >= since && /^(batchS|s)ignDataItem$/.test(method))
      .map(({ id, at, method, items, bytes }) => {
        const answer = result.walletMessages.find((message) => message.type === 'RESPONSE' && message.id === id);
        return { method, items, bytes, ms: answer && answer.at - at, ...(answer?.error && { error: answer.error }) };
      });
  async function step(id, title, run) {
    if (steps && !['1', '2', '3', ...steps].includes(id[0])) return;
    const entry = { step: id, title };
    const started = Date.now();
    try {
      Object.assign(entry, await run(entry));
      entry.pass = true;
    } catch (error) {
      entry.pass = false;
      entry.error = error.message;
      await page.screenshot({ path: shot(id + '-failure') }).catch(() => {});
      const text = await page
        .locator('body')
        .innerText({ timeout: 5000 })
        .catch(() => '');
      writeFileSync(path.join(dir, id + '-failure.txt'), text.slice(0, 6000));
    }
    entry.ms = Date.now() - started;
    entry.walletRequests = walletRequests(started);
    // The web wallet refuses requests over its rate limit: name it as the cause.
    const refused = result.walletMessages.filter(({ at, error }) => at >= started && error?.code === 'rate-limit');
    if (refused.length) {
      entry.rateLimited = refused.length;
      const cause = `the wallet refused ${refused.length} request(s): ${refused[0].error.message}`;
      entry.error = entry.pass ? cause : `${entry.error} [${cause}]`;
      entry.pass = false;
    }
    result.steps.push(entry);
    console.log(`${entry.pass ? 'pass' : 'FAIL'} ${mode} ${id} ${title}${entry.pass ? '' : ': ' + entry.error}`);
    save();
    return entry;
  }

  // Wallet setup, through the wallet's own screens.
  if (mode === 'extension') {
    const walletPage = await context.newPage();
    const extensionId = new URL(context.serviceWorkers()[0].url()).host;
    await walletPage.goto(`chrome-extension://${extensionId}/index.html`);
    result.setup = await W.setUpWallet(walletPage, {
      password,
      keyfile,
      bundlerUrl: W.BUNDLER_URL,
      gatewayUrl: W.GATEWAY_URL,
      screenshots: { network: shot('0-wallet-network'), signing: shot('0-wallet-signing') },
    });
    await walletPage.close();
    // The wallet's screen lists the new routes before its background has
    // stored them; until then the background still asks arweave.net.
    const storedGateway = () =>
      worker.evaluate(
        async () => (await chrome.storage.local.get('permawebosNetworkSettings')).permawebosNetworkSettings?.gatewayUrl
      );
    const deadline = Date.now() + 15_000;
    while ((await storedGateway()) !== W.GATEWAY_URL && Date.now() < deadline) await delay(100);
    result.walletConfiguredAt = Date.now();
  }

  // Every address keeps the same path and query, so moving between them is
  // the page's own navigation, not a reload.
  // A gateway redirects the page to its subdomain: after the first load the
  // addresses are the page's own, so moving between them is not a reload.
  let pageHref = PAGE.href;
  const url = (route = '') =>
    pageHref +
    (mode === 'web' ? `${PAGE.search ? '&' : '?'}web-wallet=${encodeURIComponent(WALLET_URL)}` : '') +
    '#/' +
    route;
  let legacy;

  // 1. Load: home, search, a legacy video playing.
  const opened = noVideo ? 'opens' : 'plays';
  await step('1', `the home page has claims, search finds results, and a legacy video ${opened}`, async (entry) => {
    await page.goto(url());
    pageHref = new URL(page.url()).origin + PAGE.pathname + PAGE.search;
    // Loaded tiles, not their placeholders; or, when the harness refused every hour the page asked
    // for, the page's own message.
    const claims = page.locator('main .claim-tile__header .claim-preview__title');
    const unavailable = page.getByText('The homepage is temporarily unavailable.');
    await claims.nth(3).or(unavailable).first().waitFor();
    await delay(2000);
    entry.homeLinks = await claims.count();
    entry.homeTitles = (await claims.allInnerTexts()).slice(0, 8);
    entry.homeUnavailable = await unavailable.isVisible();
    await page.screenshot({ path: shot('1-home') });
    const search = page.getByPlaceholder('Search');
    await search.fill(SEARCH_TERM);
    await search.press('Enter');
    // Loaded results; the video is the first one from a channel, to follow.
    const results = page.locator('main li .claim-preview-info a');
    await results.first().waitFor();
    await delay(2000);
    entry.searchResults = await results.count();
    entry.searchTitles = (await results.allInnerTexts()).slice(0, 5);
    await page.screenshot({ path: shot('1-search') });
    const video = page
      .locator('main li')
      .filter({ has: page.locator('.claim-preview__channel-staked') })
      .locator('.claim-preview-info a[href*="/outputs/"]')
      .first();
    const href = await video.getAttribute('href');
    legacy = { href, route: href.slice(href.indexOf('#/') + 2) };
    await video.click();
    legacy.title = await page.locator('main h1').first().innerText();
    entry.video = legacy;
    if (!noVideo) entry.playback = await playback(page);
    await page.screenshot({ path: shot('1-legacy-video') });
    entry.homepageHours = homepageHours(net.log);
    const answered = Object.keys(entry.homepageHours).some((hour) => hour.endsWith(' 200'));
    if (!(entry.homeUnavailable && hours && !answered)) assert.ok(entry.homeLinks > 0, 'The home page has no claims');
    assert.ok(entry.searchResults > 0, 'Search found nothing');
  });

  // 2. Sign up with the wallet.
  await step(
    '2',
    'sign up with the wallet, choosing a channel name; no Gateway or cookie wallet is offered',
    async (entry) => {
      await page
        .getByRole('button', { name: 'Sign Up' })
        .or(page.getByRole('link', { name: 'Sign Up' }))
        .first()
        .click();
      const choice = page.getByRole('combobox', { name: 'Signing wallet' });
      await choice.waitFor();
      entry.options = await choice
        .locator('option')
        .evaluateAll((options) =>
          options.map((option) => ({ label: option.textContent, disabled: option.disabled, selected: option.selected }))
        );
      entry.formText = await page.locator('main').innerText();
      await page.screenshot({ path: shot('2-wallet-choice') });
      assert.ok(!/gateway|cookie/i.test(entry.formText), 'The sign-up mentions a Gateway or cookie wallet');
      const selected = entry.options.find((option) => option.selected)?.label;
      assert.equal(selected, mode === 'extension' ? 'PermawebOS extension' : 'PermawebOS web wallet');
      if (mode === 'web') entry.walletSetup = await setUpEmbeddedWallet();
      entry.name = 'e2e' + Date.now().toString(36);
      await page.getByRole('textbox', { name: 'yourname' }).fill(entry.name);
      const before = mark();
      await page.getByRole('button', { name: 'Create account' }).click();
      // The page reloads signed in, then saves its preferences by itself.
      await page.waitForURL((address) => !address.hash.includes('signup'), { timeout: 120_000 });
      entry.lockedAfterReload = (await handsOff()).includes(LOCKED);
      await quietShot('2-after-reload');
      entry.windowsAfterReload = windowsSince(before);
      if (entry.lockedAfterReload) await unlock((entry.afterReload = {}));
      await openMenu(page);
      entry.menu = await page.getByRole('menu').innerText();
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'hidden' });
      assert.match(entry.menu, new RegExp(entry.name), 'The account menu does not name the new channel');
      await settle(before, { quietMs: 10_000 });
      const write = await checkWrite(before, { name: 'sign-up', connect: true });
      entry.write = write;
      entry.automaticWrites = write.automatic;
      await page.screenshot({ path: shot('2-signed-up') });
      assertWrite(write);
    }
  );

  // 3. Writes on the legacy video and the account.
  const writes = {};
  const written = {};
  let unlockedAt;
  async function write(id, title, act) {
    return step(id, title, async (entry) => {
      const before = mark();
      const started = Date.now();
      entry.shown = await act(entry);
      entry.shownMs = Date.now() - started;
      written[id] = true;
      await settle(before);
      entry.write = await checkWrite(before, { name: id });
      writes[id] = entry.write;
      await page.screenshot({ path: shot(id) });
      assertWrite(entry.write);
    });
  }

  // The legacy video's page, with the video paused: the page plays the next
  // claim when one ends, and the writes must stay on this one.
  async function openLegacy() {
    await page.goto(url(legacy.route));
    await page.locator('main h1').first().waitFor();
    // With no media the player stays on its poster: nothing plays.
    if (noVideo) return;
    const video = page.locator('video').first();
    await video.waitFor({ state: 'attached' });
    for (let i = 0; i < 40 && !(await video.evaluate((element) => element.currentTime > 0)); i++) await delay(250);
    await video.evaluate((element) => element.pause());
  }
  const onLegacy = () => assert.ok(page.url().endsWith('#/' + legacy.route), `Left the legacy video for ${page.url()}`);

  await openLegacy();
  await write('3a-profile', 'edit the profile title and description', async () => {
    // The header can re-render while the account loads, closing its menu.
    for (let attempt = 1; ; attempt++) {
      await openMenu(page);
      try {
        await page
          .getByRole('menu')
          .getByRole('link', { name: /My Channel Page/ })
          .click({ timeout: 10_000 });
        break;
      } catch (error) {
        if (attempt === 3) throw error;
      }
    }
    await page.getByRole('main').getByRole('button', { name: 'Edit', exact: true }).click();
    written.title = 'E2E title ' + Date.now().toString(36);
    written.bio = 'Written by the wallet harness at ' + new Date().toISOString();
    const main = page.locator('main');
    await main.getByRole('textbox').first().fill(written.title);
    await main.getByRole('combobox', { name: 'Bio' }).fill(written.bio);
    await main.getByRole('button', { name: 'Save profile' }).click();
    await page.getByText(written.bio).first().waitFor();
    await page.getByText(written.title).first().waitFor();
    written.channel = page
      .url()
      .slice(page.url().indexOf('#/') + 2)
      .replace(/\?.*$/, '');
    return 'title and bio';
  });

  await openLegacy();
  await write('3b-comment', 'comment on the legacy video', async () => {
    onLegacy();
    written.comment = 'Harness comment ' + Date.now();
    await page.getByRole('combobox', { name: /Comment as/ }).fill(written.comment);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.getByText(written.comment).first().waitFor();
    return 'comment';
  });

  await write('3c-react', 'like the legacy video', async () => {
    onLegacy();
    const like = page.getByRole('button', { name: 'I like this' });
    assert.ok(!/button--fire/.test(await like.getAttribute('class')), 'Already liked');
    await like.click();
    await page.waitForFunction(() => /button--fire/.test(document.querySelector('.button-like')?.className));
    return 'liked';
  });

  await write('3d-follow', "follow the legacy video's channel", async () => {
    onLegacy();
    await page.getByRole('main').getByRole('button', { name: 'Follow', exact: true }).first().click();
    await page.getByRole('main').getByRole('button', { name: 'Following', exact: true }).first().waitFor();
    return 'Following';
  });

  await write('3e-playlist', 'create a playlist and add the video', async () => {
    onLegacy();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'New Playlist' }).click();
    written.playlist = 'Harness list ' + Date.now().toString(36);
    await dialog.getByRole('textbox', { name: 'My Awesome Playlist' }).fill(written.playlist);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    const box = dialog.getByRole('checkbox', { name: written.playlist });
    await box.waitFor();
    await page.waitForFunction(
      (name) =>
        [...document.querySelectorAll('[role=dialog] input[type=checkbox]')].some(
          (input) => input.checked && input.closest('li')?.textContent.includes(name)
        ),
      written.playlist
    );
    await page.screenshot({ path: shot('3e-playlist-dialog') });
    await dialog.getByRole('button', { name: 'Done' }).click();
    return 'checked in Save to…';
  });

  await write('3f-preference', 'change an encrypted preference (24-hour clock)', async () => {
    await page.goto(url('$/settings'));
    const box = page.locator('.settings-row', { hasText: '24-hour clock' }).getByRole('checkbox');
    await box.waitFor();
    // The page loads the stored preferences on entering its settings, and
    // they replace a change made before they arrive.
    await delay(3000);
    written.clock24h = !(await box.isChecked());
    await box.click({ force: true });
    await delay(2000);
    assert.equal(await box.isChecked(), written.clock24h, 'The change did not stay');
    // Settings are stored when the user leaves the page.
    await page
      .getByRole('button', { name: 'Save' })
      .or(page.getByRole('link', { name: 'Save' }))
      .first()
      .click();
    return `24-hour clock ${written.clock24h ? 'on' : 'off'}`;
  });

  await reloadCheck();
  if (uploading) await uploads();
  if (steps && !steps.includes('5'))
    writeFileSync(
      path.join(dir, 'requests.json'),
      JSON.stringify(
        net.log.map(({ body, ...request }) => request),
        null,
        1
      ) + '\n'
    );

  // 5. The network trace.
  await step(
    '5',
    "the page asks no public bundler or Arweave gateway and sends no cookies; the wallet's own traffic is listed",
    async (entry) => {
      const requests = net.log.map(({ body, ...request }) => request);
      writeFileSync(path.join(dir, 'requests.json'), JSON.stringify(requests, null, 1) + '\n');
      const publicUploads = requests.filter(({ url }) => PUBLIC_UPLOAD_HOSTS.test(new URL(url).hostname));
      entry.publicUploadHosts = {
        page: publicUploads.filter(({ source }) => source === 'page'),
        walletBeforeConfigured: publicUploads.filter(
          ({ source, at }) => source === 'wallet' && at < (result.walletConfiguredAt ?? Infinity)
        ),
        walletAfterConfigured: publicUploads.filter(
          ({ source, at }) => source === 'wallet' && at >= (result.walletConfiguredAt ?? Infinity)
        ),
      };
      // What the wallet asked of a public host: its GraphQL queries by name.
      entry.walletPublicQueries = countBy(
        publicUploads.filter(({ source }) => source !== 'page'),
        ({ url, asked, at }) =>
          `${at < (result.walletConfiguredAt ?? Infinity) ? 'before' : 'after'} setup: ${new URL(url).host}${new URL(url).pathname} ${asked?.match(/query (\w+)/)?.[1] ?? ''}`.trim()
      );
      entry.forbiddenPaths = requests.filter(({ url }) => FORBIDDEN_PATHS.test(url));
      entry.cookieHeaders = requests.filter(({ cookie, source }) => cookie && source === 'page');
      entry.credentialsInclude = credentials.filter(({ frame }) => frame.startsWith(PAGE.origin));
      entry.cookies = (await context.cookies()).map(({ name, domain }) => `${name}@${domain}`);
      // Aborted by the harness (`W.guardNetwork`): none of these left the machine.
      entry.offLoopbackHosts = countBy(
        requests.filter(({ url }) => /^https?:/.test(url) && !/^(127\.0\.0\.1|localhost)$/.test(new URL(url).hostname)),
        ({ url, source }) => `${source} ${new URL(url).host}`
      );
      entry.requestCount = requests.length;
      entry.homepageHours = homepageHours(net.log);
      // The wallet's own traffic is listed, and blocked: only the page's
      // requests must never reach a public host.
      assert.deepEqual(entry.publicUploadHosts.page, [], 'The page asked a public upload host');
      assert.deepEqual(entry.forbiddenPaths, [], 'A request went to ~relay, ~secret or ~message/commit');
      assert.deepEqual(entry.cookieHeaders, [], 'The page sent cookies');
      assert.deepEqual(entry.credentialsInclude, [], 'The page asked for credentials: include');
      assert.deepEqual(
        entry.cookies.filter((cookie) => /^(secret|wallet)-/.test(cookie)),
        [],
        'A secret- or wallet- cookie is set'
      );
    }
  );

  if (unlockedAt) result.windowsAfterUnlock = windows.log.filter(({ at }) => at > unlockedAt);
  // The most requests the wallet received in any minute (the web wallet
  // refuses more than 60), and which calls they were.
  const requests = result.walletMessages.filter(({ type }) => type === 'REQUEST');
  const peak = requests
    .map(({ at }) => requests.filter((request) => request.at >= at && request.at < at + 60_000))
    .reduce((most, minute) => (minute.length > most.length ? minute : most), []);
  result.walletRequestsPeakPerMinute = {
    requests: peak.length,
    from: peak[0] && new Date(peak[0].at).toISOString(),
    methods: countBy(peak, ({ method }) => method),
  };
  return result;

  async function reloadCheck() {
    await step('3g-reload', 'after a reload every write is still there', async (entry) => {
      const before = mark();
      await page.goto(url(legacy.route));
      await page.reload();
      const text = await handsOff();
      await quietShot('3g-on-load');
      const seen = {};
      const visible = (locator, timeout = 30_000) =>
        locator
          .first()
          .waitFor({ timeout })
          .then(
            () => true,
            () => false
          );
      // The web wallet is locked after a reload: the page says so and opens
      // no window by itself. Unlock asks for the password, then to connect.
      entry.windowsOnLoad = windowsSince(before);
      entry.lockedBanner = text.includes(LOCKED);
      if (mode === 'web') {
        seen.lockedBanner = entry.lockedBanner;
        assert.deepEqual(entry.windowsOnLoad, [], 'A wallet window opened on load');
        if (seen.lockedBanner) {
          await unlock(entry);
          seen.unlocked = entry.unlocked;
          unlockedAt = Date.now();
          await page.screenshot({ path: shot('3g-unlocked') });
        }
      }
      await openLegacy();
      if (written['3b-comment']) seen.comment = await visible(page.getByText(written.comment), 60_000);
      if (written['3c-react'])
        seen.liked = await page
          .waitForFunction(() => /button--fire/.test(document.querySelector('.button-like')?.className), null, {
            timeout: 30_000,
          })
          .then(
            () => true,
            () => false
          );
      if (written['3d-follow'])
        seen.following = await visible(page.getByRole('main').getByRole('button', { name: 'Following', exact: true }));
      await page.screenshot({ path: shot('3g-reload-video') });
      if (written['3a-profile']) {
        // A channel with no uploads has no About tab: its editor shows the bio.
        await page.goto(url(written.channel + '?view=edit'));
        const main = page.locator('main');
        const bio = main.getByRole('combobox', { name: 'Bio' });
        await bio.waitFor();
        await delay(2000);
        seen.profileTitle = (await main.getByRole('textbox').first().inputValue()) === written.title;
        seen.profileBio = (await bio.inputValue()) === written.bio;
        await page.screenshot({ path: shot('3g-reload-profile') });
      }
      if (written['3e-playlist']) {
        await page.goto(url('$/playlists'));
        seen.playlist = await visible(page.getByText(written.playlist));
        if (seen.playlist) {
          await page.getByText(written.playlist).first().click();
          seen.playlistHasVideo = await visible(page.getByText(legacy.title));
        }
        await page.screenshot({ path: shot('3g-reload-playlist') });
      }
      await page.goto(url('$/settings'));
      const box = page.locator('.settings-row', { hasText: '24-hour clock' }).getByRole('checkbox');
      seen.settingsPage = await visible(box, 60_000);
      await delay(3000);
      if (written['3f-preference'] && seen.settingsPage) seen.preference = (await box.isChecked()) === written.clock24h;
      await page.screenshot({ path: shot('3g-reload-settings') });
      // Leaving the settings saves them again, if the page finds a change.
      await page.goto(url());
      await settle(before, { requireUpload: false, quietMs: 15_000 });
      entry.seen = seen;
      entry.windows = windowsSince(before);
      entry.writesAfterReload = storedSince(before).length;
      entry.notWritten = ['3a-profile', '3b-comment', '3c-react', '3d-follow', '3e-playlist', '3f-preference'].filter(
        (id) => !written[id]
      );
      const missing = Object.entries(seen)
        .filter(([, value]) => !value)
        .map(([key]) => key);
      assert.deepEqual(missing, [], `Missing after reload: ${missing.join(', ')}`);
    });
  }

  async function uploads() {
    // 4. Video upload, then playback after a reload.
    const uploaded = {};
    for (const [id, clip, seconds] of [
      ['4a-upload-typical', 'typical', 4],
      ['4b-upload-long', 'long', 30],
    ]) {
      await step(
        id,
        `upload a ${seconds} s clip (${clip}); pieces stay on the node, the metadata is dispatched`,
        async (entry) => {
          entry.clipBytes = statSync(clips[clip]).size;
          // In the page, as a user would: a reload locks the web wallet. A
          // form left by a failed upload is cleared first.
          await page.goto(url('$/upload'));
          const clear = page.locator('main').getByRole('button', { name: 'Clear', exact: true });
          await page.getByRole('button', { name: 'Select File' }).or(clear).first().waitFor();
          if (await clear.isVisible()) await clear.click();
          const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            page.getByRole('button', { name: 'Select File' }).click(),
          ]);
          await chooser.setFiles(clips[clip]);
          await page.getByRole('button', { name: 'Next' }).click();
          entry.title = `Harness clip ${clip} ${Date.now().toString(36)}`;
          await page.getByRole('textbox', { name: 'Descriptive titles work best' }).fill(entry.title);
          await page
            .getByRole('textbox', { name: /What is your content about/ })
            .fill(`A ${seconds} s clip from the wallet harness.`);
          await page
            .getByRole('button', { name: /^Thumbnail at / })
            .first()
            .click();
          await page.getByRole('button', { name: 'Next' }).click();
          await page.getByRole('button', { name: 'Next' }).click();
          await page.screenshot({ path: shot(id + '-publish') });
          const before = mark();
          await page.getByRole('button', { name: 'Publish', exact: true }).click();
          const error = page.getByText('Error message');
          const published = Date.now();
          // One loop, not a race: a locator wait left running would keep
          // touching the page, and so activating it, after the step.
          let done = 'timeout';
          while (Date.now() - published < 180_000) {
            if (bundler.uploads.length > before.uploads) done = 'dispatched';
            else if (await error.isVisible()) done = 'error';
            else await delay(500);
            if (done !== 'timeout') break;
          }
          assert.notEqual(done, 'timeout', 'The upload neither finished nor failed');
          if (done === 'error') {
            entry.pageError = await error.locator('..').innerText();
            await page.screenshot({ path: shot(id + '-error') });
            await page.getByRole('button', { name: 'OK' }).click();
            throw new Error(`The upload failed: ${entry.pageError.replace(/\s+/g, ' ')}`);
          }
          entry.publishMs = Date.now() - published;
          await settle(before);
          const requests = storedSince(before);
          const stored = await Promise.all(requests.map(describeStored));
          const pieces = stored.filter(({ route }) => route === 'video');
          const items = stored.filter(({ route }) => route === 'item');
          entry.pieces = pieces.map(({ id, owner, bytes }) => ({ id, owner, bytes }));
          // The wallet's signing calls, and when the node had each piece.
          entry.signing = signingSince(before);
          entry.storedAt = requests.map(({ at }) => at - published);
          entry.items = items.map(({ id, owner, tags }) => ({ id, owner, type: tags.Type || tags.device }));
          const dispatched = await describeDispatched(before);
          entry.dispatched = dispatched;
          entry.windows = windowsSince(before);
          await page.screenshot({ path: shot(id + '-done') });
          assert.ok(pieces.length > 0, 'No video piece was stored');
          for (const item of stored) assert.equal(item.owner, account, `${item.id} is not signed by the account`);
          for (const item of stored) assert.equal(item.posts, 1, `${item.id} was stored ${item.posts} times`);
          assert.equal(dispatched.length, 1, `${dispatched.length} items dispatched`);
          const inner = dispatched[0].inner;
          for (const piece of pieces) assert.ok(!inner.includes(piece.id), `Piece ${piece.id} was dispatched`);
          assert.deepEqual(
            inner,
            items.map(({ id }) => id)
          );
          const reference = items.find(({ tags }) => tags.device === 'reference@1.0');
          assert.ok(reference, 'No upload reference');
          entry.reference = reference.id;
          uploaded[clip] = reference.id;
          assert.deepEqual(entry.windows, [], 'A wallet window opened');
        }
      );
    }

    await step('4c-playback', 'after a reload each upload plays; the long one seeks to 20 s', async (entry) => {
      const before = mark();
      assert.ok(Object.keys(uploaded).length, 'Nothing was uploaded');
      const failed = [];
      for (const [clip, reference] of Object.entries(uploaded)) {
        try {
          await page.goto(url(`$/id/${reference}`));
          await page.reload();
          entry[`${clip}LockedBanner`] = (await handsOff()).includes(LOCKED);
          await page.locator('main h1').first().waitFor();
          entry[clip] = await playback(page);
          if (clip === 'long') entry.seek = await playback(page, 20);
        } catch (error) {
          failed.push(`${clip}: ${error.message}`);
        }
        await page.screenshot({ path: shot(`4c-playback-${clip}`) });
      }
      entry.windows = windowsSince(before);
      assert.deepEqual(failed, [], failed.join('; '));
      assert.deepEqual(entry.windows, [], 'A wallet window opened');
    });
  }

  // The embedded wallet, set up before the page asks it anything: the page
  // has no control that opens it, so this calls the SDK's `open()` on the
  // provider the page made. Its "I already have a wallet" opens the
  // wallet's own window, where the key is imported and the sinks are set.
  async function setUpEmbeddedWallet() {
    const frame = page.frameLocator('iframe[src*="permawebos-web-wallet"]');
    await page.waitForFunction(() => document.querySelector('iframe[src*="permawebos-web-wallet"]'));
    const opened = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[src*="permawebos-web-wallet"]');
      let fiber = iframe[Object.keys(iframe).find((key) => key.startsWith('__reactFiber$'))];
      for (; fiber; fiber = fiber.return) {
        if (typeof fiber.memoizedProps?.provider?.open === 'function') {
          fiber.memoizedProps.provider.open();
          return true;
        }
      }
      return false;
    });
    assert.ok(opened, "Could not open the embedded wallet through the page's provider");
    await frame.getByRole('button', { name: 'I already have a wallet' }).click();
    const walletWindow = await W.waitForPage(context, (candidate) => candidate.url().includes('surface=standalone'));
    const setup = await W.setUpWallet(walletWindow, {
      password,
      keyfile,
      bundlerUrl: W.BUNDLER_URL,
      gatewayUrl: W.GATEWAY_URL,
      screenshots: { network: shot('0-wallet-network'), signing: shot('0-wallet-signing') },
    });
    await walletWindow.close();
    await page.screenshot({ path: shot('0-embedded-wallet') });
    await page.getByRole('button', { name: 'Close wallet' }).click();
    await page.getByRole('button', { name: 'Close wallet' }).waitFor({ state: 'hidden' });
    result.walletConfiguredAt = Date.now();
    result.setup = setup;
    return setup;
  }

  // Waits until the action's writes are done: a new dispatch, then nothing
  // stored or dispatched for `quietMs`.
  async function settle(before, { requireUpload = true, quietMs = 4000 } = {}) {
    const count = () => storedSince(before).length + bundler.uploads.length;
    if (requireUpload) await waitFor(() => bundler.uploads.length > before.uploads, 120_000);
    let last = count();
    let quiet = Date.now();
    while (Date.now() - quiet < quietMs) {
      await delay(500);
      if (count() !== last) [last, quiet] = [count(), Date.now()];
    }
  }

  function storedSince(before) {
    return net.log
      .slice(before.net)
      .filter(
        ({ method, url }) => method === 'POST' && [NODE + STORE_ITEM_PATH, NODE + STORE_VIDEO_PATH].includes(url)
      );
  }

  function windowsSince(before) {
    return windows.log.slice(before.windows).map(({ kind, url }) => `${kind} ${url.replace(/\?.*/, '')}`);
  }

  async function describeStored(request, _index, all) {
    const item = await W.verifyItem(request.body);
    return {
      id: item.id,
      valid: item.valid,
      owner: item.ownerAddress,
      route: request.url === NODE + STORE_VIDEO_PATH ? 'video' : 'item',
      status: request.status,
      bytes: request.body.length,
      tags: Object.fromEntries(item.tags.map(({ name, value }) => [name, value])),
      posts: (await Promise.all(all.map(async (other) => (await W.verifyItem(other.body)).id))).filter(
        (id) => id === item.id
      ).length,
    };
  }

  async function describeDispatched(before) {
    return Promise.all(
      bundler.uploads.slice(before.uploads).map(async (upload) => {
        const item = await W.verifyItem(upload.body);
        const inner = await Promise.all(
          W.unbundleItems(item.data).map(async ({ bytes }) => (await W.verifyItem(bytes)).id)
        );
        return { id: upload.id, valid: item.valid, owner: item.ownerAddress, path: upload.path, inner };
      })
    );
  }

  // One user action's writes: (a) windows, (b) storing POSTs, (c) dispatches.
  async function checkWrite(before, { name, connect = false }) {
    const stored = await Promise.all(storedSince(before).map(describeStored));
    const dispatched = await describeDispatched(before);
    const opened = windows.log.slice(before.windows);
    const report = {
      name,
      stored: stored.map(({ id, owner, route, status, posts, tags }) => ({
        id,
        owner,
        route,
        status,
        posts,
        type: tags.Type || tags.device || tags.schema,
      })),
      dispatched,
      windows: opened.map(({ kind, shown, glimpse, closedAfterMs, answered, url }) => ({
        kind,
        url: url.replace(/(trusted-channel|requestId)=[^&]*&?/g, ''),
        shown: shown ?? glimpse,
        closedAfterMs,
        answered,
      })),
      forbidden: net.log
        .slice(before.net)
        .filter(({ url }) => FORBIDDEN_PATHS.test(url))
        .map(({ url }) => url),
    };
    // Sign-up is followed by a write the page makes by itself.
    report.automatic = connect ? dispatched.slice(1) : [];
    report.expectedWindows = connect ? ['connect'] : [];
    return report;
  }

  function assertWrite(report) {
    const unexpected = report.windows.filter(
      ({ kind }) => kind !== 'unlock' && !(kind === 'connect' && report.expectedWindows.includes('connect'))
    );
    assert.deepEqual(unexpected, [], `(a) wallet windows opened: ${JSON.stringify(unexpected)}`);
    if (report.expectedWindows.includes('connect'))
      assert.equal(report.windows.filter(({ kind }) => kind === 'connect').length, 1, '(a) connect did not ask once');
    assert.ok(report.stored.length > 0, '(b) nothing was stored');
    for (const item of report.stored) {
      assert.equal(item.posts, 1, `(b) ${item.id} was stored ${item.posts} times`);
      assert.equal(item.status, 200, `(b) storing ${item.id} answered ${item.status}`);
      assert.equal(item.owner, account, `(b) ${item.id} is not signed by the account`);
    }
    assert.deepEqual(report.forbidden, [], '(b) a request went to ~relay, ~secret or ~message/commit');
    assert.ok(report.dispatched.length >= 1, '(c) nothing was dispatched');
    const all = report.dispatched.flatMap(({ inner }) => inner);
    assert.deepEqual(
      [...all].sort(),
      report.stored.map(({ id }) => id).sort(),
      '(c) the dispatched items are not the stored ones'
    );
    for (const item of report.dispatched) assert.equal(item.owner, account, '(c) dispatched by another key');
    assert.equal(report.dispatched.length - report.automatic.length, 1, '(c) not one dispatch for the action');
    assert.ok(
      report.dispatched.every(({ path }) => path === '/v1/tx'),
      '(c) not posted to the bundler upload route'
    );
  }
}

// Every request the browser makes, with its source: the page (its frames
// and its service worker) or the wallet (the extension, the hosted wallet's
// frame and windows). Storing POSTs keep their body.
function traceNetwork(context) {
  const log = [];
  const entries = new WeakMap();
  context.on('request', (request) => {
    let origin = '';
    try {
      const from = new URL(request.serviceWorker()?.url() ?? request.frame().url());
      origin = `${from.protocol}//${from.host}`;
    } catch {
      origin = '';
    }
    const entry = {
      at: Date.now(),
      method: request.method(),
      url: request.url(),
      resourceType: request.resourceType(),
      source: PAGE_ORIGINS.includes(origin) ? 'page' : origin ? 'wallet' : 'unknown',
      from: origin,
    };
    if (request.method() === 'POST' && request.url().includes('~ans104@1.0/deserialize'))
      entry.body = request.postDataBuffer();
    // What a request off the machine asked, to name its sender.
    else if (!/^(127\.0\.0\.1|localhost)$/.test(new URL(request.url()).hostname) && request.postData())
      entry.asked = request.postData().slice(0, 400);
    entries.set(request, entry);
    log.push(entry);
  });
  const finish = async (request, failure) => {
    const entry = entries.get(request);
    if (!entry) return;
    if (failure) entry.failure = failure;
    const response = await request.response().catch(() => null);
    if (response) entry.status = response.status();
    if (entry.source === 'page') entry.cookie = 'cookie' in (await request.allHeaders().catch(() => ({})));
  };
  context.on('requestfinished', (request) => finish(request));
  context.on('requestfailed', (request) => finish(request, request.failure()?.errorText));
  return { log };
}

// Every window the browser opens. Wallet approvals are answered: a connect
// is approved, an unlock gets the password, a signature is approved and
// noted. Anything else is rejected.
function watchWindows(context, { password, shot }) {
  const log = [];
  context.on('page', async (page) => {
    const entry = { at: Date.now(), url: page.url(), kind: 'window' };
    log.push(entry);
    if (!W.isApprovalWindow(page)) return;
    entry.kind = 'approval';
    const index = log.length;
    const closed = page.waitForEvent('close', { timeout: 120_000 }).then(
      () => ((entry.closedAfterMs = Date.now() - entry.at), 'closed'),
      () => 'open'
    );
    // What a window shows, even one that closes by itself.
    (async () => {
      while (!page.isClosed()) {
        const text = await page
          .locator('body')
          .innerText({ timeout: 250 })
          .catch(() => '');
        if (text.trim() && !entry.glimpse)
          await page.screenshot({ path: shot(`window-${index}-first`) }).catch(() => {});
        if (text.trim()) entry.glimpse = text.slice(0, 600);
        await delay(100);
      }
    })();
    const show = (locator, kind) =>
      locator.waitFor({ timeout: 60_000 }).then(
        () => kind,
        () => new Promise(() => {})
      );
    const buttons = (name) => page.getByRole('button', { name, exact: true });
    const unlock = page.getByRole('textbox', { name: 'Password', exact: true });
    try {
      let kind = await Promise.race([
        closed,
        show(unlock, 'unlock'),
        show(buttons('Connect'), 'connect'),
        show(buttons('Approve'), 'approve'),
        show(buttons('Add a wallet'), 'add-wallet'),
      ]);
      if (kind === 'closed' || page.isClosed()) return void (entry.kind = 'flash');
      entry.kind = kind;
      entry.shown = (await page.locator('body').innerText()).slice(0, 800);
      await page.screenshot({ path: shot(`window-${index}-${kind}`) }).catch(() => {});
      if (kind === 'unlock') {
        await unlock.fill(password);
        await page
          .getByRole('button', { name: /^(Unlock|Continue)/ })
          .first()
          .click();
        entry.answered = 'unlocked';
        kind = await Promise.race([closed, show(buttons('Connect'), 'connect'), show(buttons('Approve'), 'approve')]);
        if (kind === 'closed') return;
        entry.after = kind;
      }
      const safe = kind === 'connect' || (kind === 'approve' && !/AR amount|Send transaction/.test(entry.shown));
      await buttons(safe ? (kind === 'connect' ? 'Connect' : 'Approve') : 'Reject').click();
      entry.answered = safe ? kind : 'Reject';
    } catch (error) {
      entry.error = page.isClosed() ? 'closed' : error.message;
    }
  });
  return { log };
}

// The page's player (not a tile's hover preview) plays: its time advances
// over three readings in a row, from where it was asked to seek to.
async function playback(page, seekTo) {
  const video = page.locator('video:not(.media__thumb-video-preview)').first();
  await video.waitFor({ state: 'attached' });
  if (seekTo !== undefined) await video.evaluate((element, time) => (element.currentTime = time), seekTo);
  const read = () =>
    video
      .evaluate((element) => ({ time: element.currentTime, paused: element.paused }))
      .catch(() => ({ time: 0, paused: true }));
  const readings = [await read()];
  let pressedPlay = false;
  for (let i = 1; i <= 60; i++) {
    await delay(250);
    if (i === 12 && readings.at(-1).paused) {
      pressedPlay = true;
      await video.evaluate((element) => element.play()).catch(() => {});
    }
    readings.push(await read());
    const [a, b, c] = readings.slice(-3);
    if (c && a.time > (seekTo ?? 1) - 1 && b.time > a.time && c.time > b.time)
      return { from: a.time, to: c.time, pressedPlay };
  }
  throw new Error(
    `Playback did not advance: ${readings
      .slice(-4)
      .map(({ time }) => time.toFixed(2))
      .join(', ')}`
  );
}

// The header can re-render while the account loads, closing its menu.
async function openMenu(page) {
  for (let attempt = 1; !(await page.getByRole('menu').isVisible()); attempt++) {
    await page.locator('header').getByRole('button').last().click();
    const shown = await page
      .getByRole('menu')
      .waitFor({ timeout: 20_000 })
      .then(
        () => true,
        () => false
      );
    if (!shown && attempt === 3) throw new Error('The header menu did not open');
  }
}

function homepageHours(log) {
  return countBy(
    log.filter(({ url }) => url.includes('lua@5.3a')),
    ({ url, status }) => `${decodeURIComponent(url).match(/hour\+integer=(\d+)/)?.[1]} ${status ?? 'pending'}`
  );
}

// RFC 4648 base32, lowercase and unpadded: a gateway's subdomain for a transaction.
function base32(bytes) {
  let [bits, value, out] = [0, 0, ''];
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) out += 'abcdefghijklmnopqrstuvwxyz234567'[(value >>> (bits -= 5)) & 31];
  }
  return bits ? out + 'abcdefghijklmnopqrstuvwxyz234567'[(value << (5 - bits)) & 31] : out;
}

function countBy(list, key) {
  const counts = {};
  for (const item of list) counts[key(item)] = (counts[key(item)] || 0) + 1;
  return counts;
}

async function waitFor(condition, timeout) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out');
    await delay(250);
  }
}
