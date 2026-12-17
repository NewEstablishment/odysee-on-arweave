// node tests/e2e/candidate.mjs <local manifest URL> [--video | --upload-search | --legacy-only]
// For a separate static host, local or https (such as arweave.net), append
// ?hb-node=<local node origin> to its page URL to use Wander.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { GATEWAY_WALLET_PATH, STORE_ITEM_PATH, STORE_VIDEO_PATH, BYTE_WRITE_PATH } from '../../ui/util/nativeWrite.mjs';
import { checkBundler } from '../scripts/stock-bundler.mjs';
import { injectWallet } from '../scripts/injected-wallet.mjs';
import { committerAddress, verifyNativeMessage } from '../../ui/util/nativeMessageVerification.ts';
import {
  normalizeReferenceMessage,
  referenceQueryPage,
  referenceSetsQuery,
  selectReferenceSet,
} from '../../ui/util/nativeReferences.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';

const base = new URL(process.argv[2]);
const node = new URL(base.searchParams.get('hb-node') || base.origin);
for (const url of [base, node]) {
  assert(
    ((url.protocol === 'http:' && (url.hostname === '127.0.0.1' || /(^|\.)localhost$/.test(url.hostname))) ||
      (url === base && url.protocol === 'https:')) &&
      !url.username &&
      !url.password,
    'Pass a local candidate URL, or an https static host with ?hb-node=<local node origin>'
  );
}
const { origin } = node;
const legacyOnly = process.argv.includes('--legacy-only');
const bundler = legacyOnly ? null : await checkBundler(origin);
const submitted = new Map();
const home = base.origin + base.pathname + base.search;
// The page is where its address lands: arweave.net redirects a manifest to
// its own sandbox subdomain, with the same path.
const site = await fetch(home, { signal: AbortSignal.timeout(20000) }).then((response) => {
  response.body?.cancel();
  return new URL(response.url);
});
const stamp = Date.now().toString(36);
const handle = 'viewer-' + stamp;
// The upload's title until upload-edit changes it.
let title = 'Candidate ' + stamp;
const comment = 'Watching ' + stamp;
const out = path.resolve(
  process.env.CANDIDATE_OUTPUT || path.join(import.meta.dirname, '../../test-results/candidate-' + stamp)
);
mkdirSync(out, { recursive: true });
console.log(out);
const save = (file, data) => writeFileSync(path.join(out, file), JSON.stringify(data, null, 2) + '\n');
const launchOptions = {
  headless: true,
  // Sandboxed macOS denies Mach port registration for Chromium child processes.
  args: process.platform === 'darwin' ? ['--single-process', '--no-zygote', '--disable-gpu'] : [],
};
const browser = await chromium.launch(launchOptions);
// Chromium denies an https page's fetches to a loopback node without this.
const contextOptions = {
  viewport: { width: 1440, height: 990 },
  locale: 'en-US',
  permissions: ['local-network-access'],
};
const context = await browser.newContext(contextOptions);
const page = await context.newPage();
const wallet = base.origin !== origin ? await injectWallet(page, 'wander') : null;
page.setDefaultTimeout(20000);
page.setDefaultNavigationTimeout(90000);
const steps = [];
const requests = new Map();
const pending = new Set();
const media = new Map();
const clip = path.join(out, 'clip-' + stamp + '.mp4');
const videoOnly = process.argv.includes('--video');
const uploadSearch = process.argv.includes('--upload-search');
const received = new Map();
let playlist, pieces;
const digest = (bytes) => createHash('sha256').update(bytes).digest('base64url');
let current, account, upload, legacy, commentId;
const idPattern = /^[\w-]{43}$/;
const hosts = (events) => [...new Set(events.map((e) => new URL(e.url).host).filter(Boolean))].sort();
const writes = () => steps.flatMap((s) => s.writes);

function capture(promise, record) {
  pending.add(promise);
  promise
    .catch((error) => {
      record.error = error.message;
    })
    .finally(() => pending.delete(promise));
}

// The ID a page read names: `GET /<ID>` on a plain host, else the cache
// device's `read`.
function readId(url) {
  const plain = /^\/([\w-]{43})$/.exec(url.pathname)?.[1];
  return plain || url.searchParams.get('read');
}

// Fetch exact committed evidence without a browser cookie. Keep the binary
// itself for each video item. Never dump browser headers or session storage.
async function readBack(write, step) {
  const { id, type } = write;
  assert.match(id || '', idPattern, 'Write did not return a message ID');
  async function get(suffix) {
    const url =
      origin +
      '/~cache@1.0/read' +
      (suffix === '/verify' ? '/verify?read=' + id + '&ids=' + id : '?read=' + id + suffix);
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: suffix ? { accept: 'application/json', 'accept-bundle': 'true' } : { accept: type },
    });
    step.network.push({ method: 'GET', url, status: response.status, source: 'readback' });
    assert(response.ok, url + ' returned ' + response.status);
    if (!suffix) {
      write.type = response.headers.get('content-type');
      return Buffer.from(await response.arrayBuffer());
    }
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  const binary = write.binary;
  const payload = await get(binary ? '' : '&accept-bundle=true');
  write.reference = !binary && payload.device === 'reference@1.0';
  let [verified, signer] = await Promise.all([
    write.reference ? null : get('/verify'),
    write.reference ? null : get('/commitments/' + id + '/committer'),
  ]);
  if (write.reference) {
    const commitment = payload.commitments[id];
    signer = commitment.committer;
    const record = { ...payload, commitments: { [id]: commitment } };
    const response = await fetch(origin + '/~message@1.0/verify', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ 'message-subject': 'record', record, ids: id }),
    });
    step.network.push({ method: 'POST', url: response.url, status: response.status, source: 'readback' });
    assert(response.ok);
    verified = await response.json();
  }
  write.signer = signer.body ?? signer;
  write.verified = String(verified.body ?? verified) === 'true';
  if (binary) {
    write.file = id + '.bin';
    writeFileSync(path.join(out, write.file), payload);
    write.bytes = payload.length;
  } else {
    write.file = id + '.json';
    save(write.file, payload);
    write.kind = payload.schema || payload.type;
  }
  assert.equal(typeof write.signer, 'string');
  assert(write.signer.length, 'No committer on ' + id);
  assert(write.verified, 'Named commitment failed verification');
}

// Playwright routes answer preflights themselves. Let Chromium send OPTIONS to the node.
const cdp = await context.newCDPSession(page);
await cdp.send('Fetch.enable');
let closing = false;
async function handlePausedRequest({ requestId, request, resourceType }) {
  const { url, method } = request;
  if (legacyOnly) {
    const { hostname, pathname } = new URL(url);
    const read =
      ['GET', 'HEAD', 'OPTIONS'].includes(method) || (method === 'POST' && pathname === '/~search-index@1.0/query');
    return [base.hostname, site.hostname, node.hostname].includes(hostname) && read
      ? cdp.send('Fetch.continueRequest', { requestId })
      : cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
  }
  const target = new URL(url).origin;
  if (
    target !== origin &&
    (!['GET', 'HEAD', 'OPTIONS'].includes(method) ||
      (resourceType === 'Document' && ![base.origin, site.origin].includes(target)))
  )
    return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
  if (url === bundler.url && method === 'POST')
    await bundler.credit(Buffer.from(request.postDataEntries[0].bytes, 'base64'));
  return cdp.send('Fetch.continueRequest', { requestId });
}
cdp.on('Fetch.requestPaused', (event) => {
  const step = current;
  handlePausedRequest(event).catch((error) => {
    if (page.isClosed()) return;
    // Navigation and Fetch.disable can cancel requests while their interception events are in flight.
    if (event.request.url !== bundler?.url && (closing || error.message.includes('Invalid InterceptionId'))) return;
    step.errors.push(error.message);
  });
});
context.on('request', (req) => {
  const url = req.url();
  if (!/^https?:/.test(url)) return;
  const entry = { at: new Date().toISOString(), method: req.method(), url, type: req.resourceType(), status: null };
  if (new URL(url).pathname === '/~arweave@2.9/tx') current.errors.push('Unexpected forwarding request ' + url);
  if (url === bundler?.url && req.method() === 'POST') {
    const raw = req.postDataBuffer();
    entry.id = digest(raw.subarray(2, 514));
    if (submitted.has(entry.id)) current.errors.push('Repeated bundler POST ' + entry.id);
    submitted.set(entry.id, raw);
  }
  if (req.headers().range) entry.range = req.headers().range;
  if (url.startsWith(origin + '/') && /\/(query|engagement|event|view-count|only)$/.test(new URL(url).pathname)) {
    try {
      entry.body = req.postDataJSON();
    } catch {}
  }
  requests.set(req, { step: current, entry });
  current.network.push(entry);
});
context.on('requestfailed', (req) => {
  const record = requests.get(req);
  if (record) record.entry.failure = req.failure()?.errorText;
});
context.on('response', (res) => {
  const req = res.request();
  const record = requests.get(req);
  if (!record) return;
  const { step, entry } = record;
  entry.status = res.status();
  if (req.url() === bundler?.url && req.method() === 'POST') entry.receipt = res.headers().id;
  const url = new URL(res.url());
  if (url.origin !== origin) return;
  if (res.headers()['content-range']) entry.contentRange = res.headers()['content-range'];
  const id = readId(url);
  // The playlist is checked in its signed form; other reads of its ID are
  // the page's reads by ID.
  const signed = id !== upload?.item.id || req.headers().accept === 'application/ans104';
  if (step.name === 'native-play' && signed && (id === upload?.item.id || pieces?.includes(id))) {
    capture(
      res.body().then((bytes) => {
        entry.bytes = bytes.length;
        received.set(id, bytes);
      }),
      entry
    );
  }
  if (
    req.method() === 'POST' &&
    [STORE_ITEM_PATH, STORE_VIDEO_PATH, BYTE_WRITE_PATH].includes(url.pathname + url.search)
  ) {
    const piece = url.pathname === STORE_VIDEO_PATH;
    const binary = piece || url.pathname === BYTE_WRITE_PATH;
    const raw = binary ? null : req.postDataBuffer();
    const write = {
      binary,
      piece,
      type: binary ? '*/*' : 'application/json',
    };
    step.writes.push(write);
    capture(
      (async () => {
        assert(res.ok(), 'Write returned HTTP ' + res.status());
        const receipt = await res.json();
        write.id = binary ? receipt.body : digest(raw.subarray(2, 514));
        entry.id = write.id;
        if (!binary) {
          assert.equal(receipt.commitments[write.id]['commitment-device'], 'ans104@1.0');
          assert.ok(submitted.get(write.id)?.equals(raw), 'Missing or different bundler POST ' + write.id);
        }
        await readBack(write, step);
        await bundler.checkItem(write.id, binary, raw);
        write.bundled = !binary;
      })(),
      write
    );
  }
  if (/\/(engagement|event|view-count|query)$/.test(url.pathname)) {
    entry.contentType = res.headers()['content-type'];
    capture(
      res.text().then((text) => {
        try {
          entry.reply = JSON.parse(text);
        } catch (error) {
          entry.error = error.message;
          entry.reply = text.slice(0, 2000);
        }
      }),
      entry
    );
  }
});
page.on('console', (msg) => {
  if (['warning', 'error'].includes(msg.type())) current.console.push([msg.type(), msg.text(), msg.location()]);
});
page.on('websocket', (socket) => current.network.push({ type: 'websocket', url: socket.url() }));

// Chromium counts received bytes even for streams cancelled before EOF.
cdp.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => {
  current.console.push(['exception', d.exception?.description || d.text, d.url, d.lineNumber + 1, d.columnNumber + 1]);
});
await cdp.send('Runtime.enable');
await cdp.send('Network.enable');
cdp.on('Network.responseReceived', ({ requestId, response, type }) => {
  if (type === 'Preflight' && response.url === bundler?.url)
    current.network.push({ method: 'OPTIONS', url: response.url, status: response.status });
  if (type !== 'Media') return;
  const chunk = { url: response.url, status: response.status, worker: response.fromServiceWorker, bytes: 0 };
  media.set(requestId, chunk);
  current.media.push(chunk);
});
cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
  const chunk = media.get(requestId);
  if (chunk) chunk.bytes += dataLength;
});

const button = (name) => page.getByRole('button', { name, exact: true });
const goto = (route) => page.goto(home + '#/' + route, { waitUntil: 'domcontentloaded' });
const reload = () => page.reload({ waitUntil: 'domcontentloaded' });
const profile = page.locator('#basic-button');
const signOut = page.locator('.menu__link--sign-out');
const searchInput = page.locator('.wunderbar__input');
const videoTile = '.claim-preview__wrapper[data-hyperbeam-claim-type="stream"]:has(.icon--Video)';
const tiles = page.locator(videoTile);
const visible = (locator) => locator.first().waitFor({ state: 'visible' });
const screenshot = (name, source = page) => source.screenshot({ path: path.join(out, name + '.png'), timeout: 10000 });

async function attempt(label, run) {
  try {
    await run();
  } catch (error) {
    current.errors.push(label + ' — ' + error.message);
  }
}

let stepNumber = 0;
async function step(name, run) {
  stepNumber++;
  if (legacyOnly && name !== 'legacy-play') return;
  if (videoOnly && !['signup', 'upload', 'native-play'].includes(name)) return;
  if (uploadSearch && name !== 'signup' && !name.startsWith('upload')) return;
  // The upload search module edits and deletes the upload itself.
  if (uploadSearch && ['upload-edit', 'upload-delete'].includes(name)) return;
  const file = String(stepNumber).padStart(2, '0') + '-' + name;
  current = { name, file, errors: [], network: [], console: [], media: [], writes: [], evidence: {} };
  steps.push(current);
  await attempt(name, () => run(current.evidence));
  await attempt('screenshot', () => screenshot(file));
  await Promise.allSettled(pending);
  current.url = page.url();
  for (const write of current.writes) {
    if (write.error) current.errors.push(write.error);
    if (account && write.piece && write.signer === account.signer)
      current.errors.push('Expected a disposable signer for ' + write.id);
    if (account && !write.piece && write.signer !== account.signer)
      current.errors.push('Expected the account signer for ' + write.id);
  }
  for (const post of current.network.filter((r) => r.url === bundler?.url && r.method === 'POST')) {
    if (post.receipt !== post.id) current.errors.push('Missing or different relay receipt ' + post.id);
    if (!current.writes.some((w) => w.id === post.id && w.bundled)) current.errors.push('Missing node copy ' + post.id);
  }
  if (current.errors.length)
    current.text = await page
      .locator('body')
      .innerText({ timeout: 2000 })
      .catch(() => '');
  save(file + '.json', current);
  console.log(current.errors.length ? 'FAIL' : 'PASS', file, current.errors, current.evidence);
}

async function stored(kind) {
  return committed((write) => write.kind === kind, kind);
}

async function committed(match, label) {
  const find = () => current.writes.find((w) => w.file && match(w));
  await expect.poll(find, { timeout: 20000, message: 'Missing committed ' + label }).toBeTruthy();
  const write = find();
  assert(!write.error, write.error);
  return { ...write, data: JSON.parse(readFileSync(path.join(out, write.file))) };
}

// The reference@1.0 init that names an exact upload item, or a set of a reference.
const json = (write) => JSON.parse(readFileSync(path.join(out, write.file)));
async function referenceTo(item) {
  return committed(
    (write) => write.reference && json(write)['reference-value'] === item && !json(write)['reference-id'],
    'reference to ' + item
  );
}

async function setOf(reference) {
  return committed((write) => write.reference && json(write)['reference-id'] === reference, 'set of ' + reference);
}

async function setTo(reference, item) {
  return committed(
    (write) => write.reference && json(write)['reference-id'] === reference && json(write)['reference-value'] === item,
    'set of ' + reference + ' to ' + item
  );
}

// The newest committed item of a kind that matches, other than those seen.
async function latest(kind, match, label, seen = []) {
  const find = () =>
    current.writes.findLast((w) => w.file && w.kind === kind && !seen.includes(w.id) && match(json(w)));
  await expect.poll(find, { timeout: 20000, message: 'Missing committed ' + label }).toBeTruthy();
  const write = find();
  assert(!write.error, write.error);
  return { ...write, data: json(write) };
}

async function nativePage() {
  assert(upload, 'No uploaded record available');
  await goto('$/id/' + upload.id);
  await visible(page.getByText(title, { exact: true }));
}

// A reference's head by the device's rules, over the device's own discovery
// query on the node, each set read back and verified by the node.
async function head(reference) {
  const owner = (write) => committerAddress(write.signer);
  const init = normalizeReferenceMessage(reference.data, reference.id, owner(reference));
  const url = origin + '/~query@1.0/graphql';
  const response = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ query: referenceSetsQuery(init.owner, init.id), variables: {} }),
    signal: AbortSignal.timeout(20000),
  });
  current.network.push({ method: 'POST', url, status: response.status, source: 'readback' });
  assert(response.ok, url + ' returned ' + response.status);
  const { candidates } = referenceQueryPage(await response.json());
  const load = async (id) => {
    const write = { id, type: 'application/json' };
    await readBack(write, current);
    return normalizeReferenceMessage(json(write), id, owner(write));
  };
  return (await selectReferenceSet(init, candidates, load)) || init;
}

// Search as a viewer does. Returns the hits the page lists once every one
// has resolved.
async function searched(term) {
  await searchInput.fill(term);
  await searchInput.press('Enter');
  await page.waitForURL((url) => decodeURIComponent(url.hash.replaceAll('+', ' ')).includes(term));
  const listed = await page.waitForFunction(
    (term) => {
      const search = window.store?.getState().search;
      // `createNormalizedSearchKey`: the query and its options.
      const key = Object.keys(search?.resultsByQuery || {}).find((key) => {
        const [query, options] = JSON.parse(key);
        return query.trim() === term && !options.related_to;
      });
      return key && !(key in search.loadingByQuery) && search.resultsByQuery[key].uris;
    },
    term,
    { timeout: 30000 }
  );
  return listed.jsonValue();
}

async function play(evidence, expected) {
  const native = idPattern.test(expected);
  const player = native
    ? page.locator('video[src^="blob:"]:visible').first()
    : page
        .locator('video[src*="' + encodeURIComponent(expected) + '"]:visible, video[src*="' + expected + '"]:visible')
        .first();
  await visible(player);
  const state = () =>
    player.evaluate((v) => ({
      src: v.currentSrc,
      time: v.currentTime,
      paused: v.paused,
      duration: v.duration,
      buffered: v.buffered.length ? v.buffered.end(0) : 0,
      error: v.error?.message,
    }));
  // A blob URL exists before hls.js has appended anything. Clicking Play
  // during attachment can toggle the pending autoplay back to paused.
  if (native) await expect.poll(async () => (await state()).buffered, { timeout: 45000 }).toBeGreaterThan(0);
  evidence.before = await state();
  if (evidence.before.paused) {
    const playButton = page.locator('.media-button--play:visible').first();
    if (await playButton.isVisible()) await playButton.click();
    else await player.click();
  }
  await expect
    .poll(
      async () => {
        const frame = (evidence.after = await state());
        return frame.time - evidence.before.time;
      },
      { timeout: 45000, message: 'Player did not advance' }
    )
    .toBeGreaterThan(1);
  const { src, buffered } = evidence.after;
  assert.equal(new URL(src).origin, site.origin);
  if (native) {
    const reads = current.network.filter((r) => readId(new URL(r.url)) === expected);
    assert(
      reads.some((r) => r.status === 200),
      'Missing playlist ' + expected
    );
    assert(buffered > 0);
    return;
  }
  assert(decodeURIComponent(src).includes(expected), 'Unexpected media ' + src);
  evidence.bytes = current.media
    .filter((r) => r.url === src && (r.status === 200 || (r.worker && r.status === 206)))
    .reduce((sum, r) => sum + r.bytes, 0);
  assert(evidence.bytes > 0 && buffered > 0, 'No media bytes from the node');
}

try {
  await step('load', async (evidence) => {
    const response = await page.goto(home, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    await searchInput.first().waitFor({ timeout: 60000 });
    // Include asynchronous homepage thumbnails in the initial load.
    await tiles
      .first()
      .waitFor({ timeout: 45000 })
      .catch(() => {});
    await delay(1500);
    evidence.hosts = hosts(current.network);
    assert.deepEqual(evidence.hosts, [...new Set([base.host, site.host, node.host])].sort());
  });

  await step('homepage', async (evidence) => {
    // WaitUntilOnPage defers later categories until the viewer scrolls.
    const rows = page.locator('.claim-grid').filter({ has: tiles });
    await rows.first().waitFor({ timeout: 45000 });
    await screenshot('02-first-row');
    await page.locator('.homePage-wrapper .claim-grid__wrapper').nth(1).scrollIntoViewIfNeeded();
    await expect
      .poll(
        async () => {
          evidence.grids = await rows.evaluateAll(
            (grids, selector) =>
              grids.map((grid) => {
                const videos = [...grid.querySelectorAll(selector)].filter(
                  (tile) => tile.offsetHeight > 0 && tile.dataset.hyperbeamClaimTitle
                );
                return { count: videos.length, rows: [...new Set(videos.map((tile) => tile.offsetTop))] };
              }),
            videoTile
          );
          return evidence.grids.filter((grid) => grid.count >= 2).length;
        },
        { timeout: 45000, message: 'Expected multiple rows of real video tiles' }
      )
      .toBeGreaterThanOrEqual(2);
  });

  await step('signup', async (evidence) => {
    await goto('$/signup');
    if (wallet) await page.locator('#signing_wallet').selectOption('wander');
    await page.locator('input[name="hyperbeam_name"]').fill(handle);
    const [generated] = await Promise.all([
      wallet
        ? { 'wallet-address': wallet }
        : page.waitForResponse(origin + GATEWAY_WALLET_PATH).then((res) => res.json()),
      button('Create account').click(),
    ]);
    // The channel is a reference@1.0 init naming its first profile item.
    const item = await stored('channel');
    account = { ...(await referenceTo(item.id)), item };
    assert.equal(item.data.name, handle);
    evidence.owner = generated['wallet-address'];
    assert.match(evidence.owner, idPattern);
    assert.equal(committerAddress(account.signer), evidence.owner);
    assert.equal(account.signer, item.signer);
    await profile.waitFor({ timeout: 60000 });
    await reload();
    await profile.click();
    await expect(signOut).toContainText(handle);
    // Playwright's URL filter excludes Secure cookies on HTTP loopback IPs.
    evidence.identityCookies = (await context.cookies()).filter(
      (c) => c.domain === node.hostname && c.name.startsWith('secret-')
    ).length;
    assert.equal(evidence.identityCookies, wallet ? 0 : 1);
    evidence.profile = account.id;
  });

  await step('profile', async (evidence) => {
    await page.keyboard.press('Escape');
    assert(account, 'No profile from signup');
    await goto('@' + handle + ':' + account.id + '?view=edit');
    const display = 'Viewer ' + stamp;
    await page.locator('input[name="profile_display_name"]').fill(display);
    await button('Save profile').click();
    // An edit is a new channel item and a set on the channel.
    const edit = await committed((write) => write.kind === 'channel' && write.id !== account.item.id, 'profile edit');
    assert.equal(edit.data.name, handle);
    assert.equal(edit.data.title, display);
    assert.equal((await setOf(account.id)).data['reference-value'], edit.id);
    await page.waitForURL((url) => !url.hash.includes('view=edit'));
    await reload();
    await visible(page.getByText(display, { exact: true }));
    evidence.display = display;
  });

  await step('upload', async (evidence) => {
    // 30 seconds of active playback are required for a qualified view.
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=10',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      '38',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-g',
      '20',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      clip,
    ]);
    await goto('$/upload');
    await page.locator('.publish-file-picker input[type=file]').setInputFiles(clip);
    const footer = page.locator('.publish-wizard__footer');
    const next = footer.getByRole('button', { name: 'Next', exact: true });
    await next.click();
    const field = page.locator('input[name="content_title"]');
    await field.fill(title);
    await field.blur();
    await next.click();
    await next.click();
    await footer.getByRole('button', { name: 'Publish', exact: true }).click();
    // The upload is a reference@1.0 init naming its item, the signed playlist.
    const item = await stored('video');
    upload = { ...(await referenceTo(item.id)), item };
    evidence.id = upload.id;
    evidence.title = title;
    evidence.media = item.id;
    assert.equal(item.data.title, title);
    assert.equal(item.data['channel-id'], account.id);
    assert.equal(upload.data.device, 'reference@1.0');
    assert.equal(upload.signer, item.signer);
    await visible(page.getByText('Success', { exact: true }));
    assert.equal(item.data['content-type'], 'application/vnd.apple.mpegurl');
    assert(!JSON.stringify(item.data).includes(origin), 'Node origin in upload metadata');
    assert.equal(item.data.type, 'video');
    playlist = wallet ? item.data.data : item.data.body;
    pieces = [...playlist.matchAll(/^(?:#EXT-X-MAP:URI=")?\/([\w-]{43})"?$/gm)].map((match) => match[1]);
    assert(pieces.length >= 7, 'Expected initialization and at least six media segments');
    await Promise.allSettled(pending);
    for (const id of [item.id, upload.id]) assert(current.writes.find((w) => w.id === id).bundled);
    assert.deepEqual(
      pieces,
      current.writes.filter((w) => w.type === 'video/mp4').map((w) => w.id)
    );
    const signers = pieces.map((id) => current.writes.find((w) => w.id === id).signer);
    assert.equal(new Set(signers).size, 1, 'Expected one disposable signer for all fragments');
    assert.notEqual(signers[0], account.signer);
    evidence.pieces = pieces;
  });

  await step('native-play', async (evidence) => {
    const close = button('Close').first();
    if (await close.isVisible()) await close.click();
    await nativePage();
    await play(evidence, upload.item.id);
    await expect.poll(() => received.size, { timeout: 45000 }).toBe(pieces.length + 1);
    const item = await verifyNativeMessage(upload.item.id, {
      loadItem: async (id) => new Uint8Array(received.get(id)).buffer,
    });
    assert(item, 'Invalid signed playlist response');
    assert.deepEqual(Buffer.from(item.rawData), Buffer.from(playlist));
    for (const request of current.network) {
      assert(!request.range, 'Unexpected Range request to ' + request.url);
      if (received.has(readId(new URL(request.url)))) {
        assert.equal(request.status, 200);
        assert(!request.contentRange);
      }
    }
    const hashes = [...playlist.matchAll(/^#SHA256:([\w-]{43})$/gm)].map((match) => match[1]);
    const parts = pieces.map((id) => received.get(id));
    assert.deepEqual(parts.map(digest), hashes);
    const fetched = path.join(out, 'player.mp4');
    writeFileSync(fetched, Buffer.concat(parts));
    // Fragmentation changes the container. Compare the encoded video and
    // audio packets from the actual player responses, without decoding.
    const streams = (file) =>
      execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', file, '-map', '0', '-c', 'copy', '-f', 'streamhash', '-hash', 'sha256', '-'],
        { encoding: 'utf8' }
      );
    evidence.streams = streams(fetched);
    assert.equal(evidence.streams, streams(clip));
  });

  await step('upload-edit', async (evidence) => {
    // An edit is a new signed item and a set on the upload's reference, whose
    // ID stays the upload's. Later steps use the edited upload.
    const word = 'revised' + stamp;
    const revised = title + ' ' + word;
    const description = 'Edited ' + stamp;
    await nativePage();
    await page.locator('.media__actions').getByRole('button', { name: 'Edit', exact: true }).click();
    const field = page.locator('input[name="content_title"]');
    await expect(field).toHaveValue(title);
    await field.fill(revised);
    await field.blur();
    const text = page.locator('textarea#content_description');
    await text.fill(description);
    await text.blur();
    const footer = page.locator('.publish-wizard__footer');
    const next = footer.getByRole('button', { name: 'Next', exact: true });
    await next.click();
    await next.click();
    await footer.getByRole('button', { name: 'Update', exact: true }).click();
    const item = await committed((write) => write.kind === 'video' && write.id !== upload.item.id, 'upload edit');
    assert.equal(item.data.title, revised);
    assert.equal(item.data.description, description);
    assert.equal(item.data['channel-id'], account.id);
    assert.equal(wallet ? item.data.data : item.data.body, playlist);
    assert.equal(item.signer, upload.signer);
    const set = await setOf(upload.id);
    assert.equal(set.data['reference-value'], item.id);
    assert.equal(set.signer, upload.signer);
    assert(!current.writes.some((w) => w.reference && !json(w)['reference-id']), 'An edit wrote a new reference');
    assert.equal((await head(upload)).id, set.id);
    evidence.reference = upload.id;
    evidence.before = upload.item.id;
    evidence.after = item.id;
    evidence.set = set.id;
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('heading', { name: 'Success', exact: true }).waitFor();
    const card = dialog.locator('.claim-preview__wrapper').first();
    assert.equal(await card.getAttribute('data-hyperbeam-claim-id'), upload.id);
    const original = title;
    upload = { ...upload, item };
    title = revised;
    await page.goto('about:blank');
    await nativePage();
    await reload();
    await visible(page.getByText(title, { exact: true }));
    await expect(page.getByText(original, { exact: true })).toHaveCount(0);
    evidence.url = page.url();
    assert(evidence.url.includes(upload.id), 'The upload moved to ' + evidence.url);
    // The index keeps every version; a hit shows the reference's head.
    evidence.hits = await searched(word);
    await visible(
      page
        .locator('.search .claim-preview__wrapper[data-hyperbeam-claim-id="' + upload.id + '"]:visible')
        .filter({ has: page.getByText(title, { exact: true }) })
    );
    evidence.word = word;
  });

  await step('comment-reaction', async (evidence) => {
    await nativePage();
    const like = page.locator('.ratio-wrapper .button-like').first();
    const dislike = page.locator('.ratio-wrapper .button-dislike').first();
    const reacted = (reaction) => latest('odysee-reaction@1.0', (data) => data.reaction === reaction, reaction);
    const posted = page.locator('li.comment').getByText(comment, { exact: true }).first();
    await attempt('comment', async () => {
      await page.locator('textarea#create__comment').first().fill(comment);
      await page.locator('form.comment-create').getByRole('button', { name: 'Comment', exact: true }).click();
      const saved = await stored('odysee-comment@1.0');
      assert.equal(saved.data['claim-id'], upload.id);
      assert.equal(saved.data.author, account.id);
      assert.equal(saved.data.body, comment);
      await visible(posted);
      evidence.comment = commentId = (await referenceTo(saved.id)).id;
    });
    // A reaction is a reference@1.0 init naming the first reaction item and
    // carrying its target; each change is a new item and a set.
    await attempt('like', async () => {
      await like.click();
      const saved = await reacted('like');
      assert.equal(saved.data.target, upload.id);
      assert.equal(saved.data.subject, 'content');
      const reference = await referenceTo(saved.id);
      assert.equal(reference.data['reference-type'], 'odysee-reaction');
      assert.equal(reference.data.target, upload.id);
      assert.equal(reference.data.subject, 'content');
      await expect(like).toHaveClass(/button--fire/);
      evidence.reaction = reference.id;
      evidence.like = saved.id;
    });
    await reload();
    await attempt('comment after reload', async () => {
      await visible(posted);
      await posted.scrollIntoViewIfNeeded();
      await screenshot('07-comment');
      evidence.commentAfterReload = await posted.innerText();
    });
    await attempt('like after reload', async () => {
      await expect(like).toHaveClass(/button--fire/, { timeout: 20000 });
      await like.scrollIntoViewIfNeeded();
      await expect(like.locator('.digit-stack')).toHaveAttribute('style', /translateY\(-10%\)/);
      evidence.likeAfterReload = 1;
    });
    await attempt('dislike then clear', async () => {
      await dislike.click();
      const disliked = await reacted('dislike');
      evidence.dislike = (await setTo(evidence.reaction, disliked.id)).id;
      await expect(dislike).toHaveClass(/button--slime/);
      await expect(like).not.toHaveClass(/button--fire/);
      await dislike.click();
      const cleared = await reacted('none');
      evidence.clear = (await setTo(evidence.reaction, cleared.id)).id;
      await expect(dislike).not.toHaveClass(/button--slime/);
      await reload();
      await expect(like.locator('.digit-stack')).toHaveAttribute('style', /translateY\(0%\)/, { timeout: 20000 });
      await expect(dislike.locator('.digit-stack')).toHaveAttribute('style', /translateY\(0%\)/);
      await expect(like).not.toHaveClass(/button--fire/);
      await expect(dislike).not.toHaveClass(/button--slime/);
      evidence.clearedAfterReload = true;
    });
  });

  await step('comment-controls', async (evidence) => {
    // The owner's hide, pin and heart on the video are one reference@1.0 init
    // carrying the video; each change is a new list and a set.
    assert(commentId, 'No native comment available');
    await nativePage();
    const row = () =>
      page
        .locator('li.comment')
        .filter({ has: page.getByText(comment, { exact: true }) })
        .first();
    const menu = async (name) => {
      await row().locator('.comment__menu .menu__button').first().click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    const controls = (match, label) =>
      latest('odysee-comment-control@1.0', (data) => data.type === 'comment-controls' && match(lists(data)), label);
    const lists = (data) => JSON.parse(data.data ?? data.body);
    await visible(row());
    await menu('Pin');
    const pinned = await controls((list) => list.pinned.includes(commentId), 'pin');
    const reference = await referenceTo(pinned.id);
    assert.equal(reference.data['reference-type'], 'odysee-comment-controls');
    assert.equal(reference.data.target, upload.id);
    evidence.controls = reference.id;
    evidence.pin = pinned.id;
    await row().locator('.comment__action--creator-like').click();
    const hearted = await controls((list) => list.hearted.includes(commentId), 'heart');
    evidence.heart = (await setTo(reference.id, hearted.id)).id;
    await reload();
    await visible(row());
    await expect(row().locator('.comment__pin')).toBeVisible({ timeout: 20000 });
    await expect(row().locator('.comment__creator-like')).toBeVisible();
    await screenshot('08-comment-pinned', row());
    await menu('Hide comment');
    const hidden = await controls((list) => list.hidden.includes(commentId), 'hide');
    evidence.hide = (await setTo(reference.id, hidden.id)).id;
    await expect(page.getByText(comment, { exact: true })).toHaveCount(0, { timeout: 20000 });
    await reload();
    await button('Hidden comments').click();
    const review = page.getByRole('region', { name: 'Hidden comments', exact: true });
    await visible(review.getByText(comment, { exact: true }));
    evidence.hiddenAfterReload = true;
  });

  await step('follow', async (evidence) => {
    const id = 'fb364ef587872515f545a5b4b3182b58073f230f';
    await goto('@veritasium:' + id);
    const follow = page.locator('.channel__quick-actions').getByTitle('Follow this channel', { exact: true });
    await visible(follow);
    await delay(2000); // The featured stream hydrates its signing channel after the header mounts.
    // The account's follows are one reference@1.0 init carrying its channel;
    // each follow, bell change and unfollow is a new list and a set.
    const actions = page.locator('.channel__quick-actions');
    const entry = (data) => JSON.parse(data.data ?? data.body).find((item) => item['channel-id'] === id);
    const listed = (match, label, seen) => latest('odysee-subscription@1.0', (data) => match(entry(data)), label, seen);
    await follow.click();
    const first = await listed((item) => item?.['notifications-disabled'] === true, 'follow');
    const reference = await referenceTo(first.id);
    assert.equal(reference.data['reference-type'], 'odysee-follows');
    assert.equal(reference.data['profile-id'], account.id);
    evidence.follows = reference.id;
    evidence.follow = first.id;
    await actions.getByRole('button', { name: 'Turn on notifications', exact: true }).click();
    const bell = await listed((item) => item?.['notifications-disabled'] === false && item['enabled-at'] > 0, 'bell');
    evidence.bell = (await setTo(reference.id, bell.id)).id;
    await actions.getByTitle('Unfollow this channel', { exact: true }).click();
    await button('Unfollow').click();
    const unfollowed = await listed((item) => !item, 'unfollow');
    evidence.unfollow = (await setTo(reference.id, unfollowed.id)).id;
    await visible(follow);
    await follow.click();
    const refollowed = await listed((item) => item?.['notifications-disabled'] === true, 'refollow', [first.id]);
    evidence.refollow = (await setTo(reference.id, refollowed.id)).id;
    await reload();
    await visible(actions.getByTitle('Unfollow this channel', { exact: true }));
    evidence.channel = id;
    await screenshot('09-channel');
    await goto('$/following/manage');
    await visible(page.getByText('Followed Channels', { exact: true }));
    await reload();
    const followed = page.locator('.claim-preview__wrapper[data-hyperbeam-claim-id="' + id + '"]').first();
    await visible(followed);
    evidence.followed = await followed.innerText();
    assert.match(evidence.followed, /veritasium/i);
  });

  await step('search', async (evidence) => {
    async function search(term, remaining = () => undefined) {
      await searchInput.fill(term, { timeout: remaining() });
      await searchInput.press('Enter', { timeout: remaining() });
      await page.waitForURL((url) => decodeURIComponent(url.hash.replaceAll('+', ' ')).includes(term), {
        timeout: remaining(),
      });
    }
    await attempt('keyword', async () => {
      await search('bitcoin');
      // A video in a channel, which legacy-social follows, on the video page
      // that it and playlist use rather than the shorts viewer.
      const result = page
        .locator(videoTile + '[data-hyperbeam-signing-channel-id]')
        .filter({ has: page.locator('.claim-preview__title', { hasText: /bitcoin/i }) })
        .filter({ hasNot: page.locator('a[href*="view=shorts"]') })
        .first();
      await visible(result);
      const data = await result.evaluate((el) => ({
        ...el.dataset,
        href: el.querySelector('a:has(.claim-preview__title)')?.href,
      }));
      // A legacy claim's current version is named by its path in its
      // transaction; the claim itself by its claim ID.
      const locator = data.hyperbeamImmutableId;
      assert.equal(locator, data.hyperbeamClaimTxid + '/outputs/' + data.hyperbeamClaimNout);
      assert.match(locator, /^[\w-]{43}\/outputs\/\d+$/);
      assert.match(data.hyperbeamClaimId, /^[0-9a-f]{40}$/);
      assert.equal(new URL(data.href).origin, site.origin);
      legacy = evidence.legacy = {
        href: data.href,
        title: data.hyperbeamClaimTitle,
        locator,
        claimId: data.hyperbeamClaimId,
      };
      await screenshot('10-keyword');
    });
    await attempt('upload title', async () => {
      const deadline = Date.now() + 30000;
      const remaining = () => Math.max(1, deadline - Date.now());
      let finished = false;
      const result = page
        .locator('.search .claim-preview__wrapper[data-hyperbeam-claim-id="' + upload.id + '"]:visible')
        .filter({ has: page.getByText(title, { exact: true }) })
        .first();
      const checkResult = async () => {
        evidence.native = await result.evaluateAll(([card]) => card?.dataset.hyperbeamClaimId);
        return evidence.native === upload.id;
      };
      try {
        await search(title, remaining);
        while (Date.now() < deadline) {
          const found = await result.waitFor({ timeout: Math.min(5000, remaining()) }).then(
            () => true,
            () => false
          );
          if (found && (await checkResult())) return;
          // Search publishes IDs before their claims finish resolving.
          const uris = await page.evaluate((term) => {
            if (!window.store) return;
            const { search, claims } = window.store.getState();
            const key = Object.keys(search.resultsByQuery).find((key) => {
              const query = new URLSearchParams(key);
              return query.get('s')?.trim() === term.trim() && !query.has('related_to');
            });
            if (!key || key in search.activeRequestIdsByQuery) return;
            const { uris } = search.resultsByQuery[key];
            if (!uris.some((uri) => claims.resolvingUris.includes(uri))) return uris;
          }, title);
          if (!uris) continue;
          finished = true;
          if (uris.includes('lbry://immutable_' + upload.id) || (await result.isVisible())) continue;
          if (Date.now() < deadline) await page.reload({ waitUntil: 'domcontentloaded', timeout: remaining() });
        }
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
      // A card can appear between the last visibility poll and its timeout.
      if (await checkResult()) return;
      assert.fail(
        finished
          ? 'Search finished without the upload within 30 s'
          : 'Search results never finished loading within 30 s'
      );
    });
  });

  await step('legacy-play', async (evidence) => {
    // Also exercise playback if the keyword search failed.
    const locator = legacy?.locator || 'a2OsMOdAMkWBpYgULjICmi8mnLjlSt9Usm-ZKp_4ZKc/outputs/0';
    evidence.route = legacy?.href ? 'search' : 'direct-path';
    await page.goto(legacy?.href || home + '#/$/id/' + locator, { waitUntil: 'domcontentloaded' });
    await play(evidence, locator);
    const src = evidence.after.src;
    assert.equal(new URL(src).pathname, site.pathname.replace(/\/*$/, '/') + 'lbry/' + locator);
    assert(
      current.media.some((r) => r.url === src && r.worker && r.bytes > 0),
      'Expected worker media'
    );
  });

  await step('legacy-social', async (evidence) => {
    // A comment, a like, a follow and a playlist name a legacy video or
    // channel by its claim ID, in the field where they name an upload or a
    // page channel by its reference ID. Each stays across a reload.
    assert(legacy && account, 'Needs a legacy claim from search and an account');
    const [tx, , nout] = legacy.locator.split('/');
    const url = origin + '/~cache@1.0/read?read=' + tx;
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'accept-bundle': 'true' },
      signal: AbortSignal.timeout(20000),
    });
    current.network.push({ method: 'GET', url, status: response.status, source: 'readback' });
    assert(response.ok, url + ' returned ' + response.status);
    const output = (await response.json()).outputs[nout];
    const claimId = output['claim-id'];
    const channelId = output['signing-channel-id'];
    assert.match(claimId, /^[0-9a-f]{40}$/);
    assert.match(channelId || '', /^[0-9a-f]{40}$/, 'The legacy video has no channel');
    evidence.claim = { locator: legacy.locator, claimId, channelId };
    const text = 'Legacy ' + stamp;
    // Not a match for the playlist step's name.
    const name = 'Legacy list ' + stamp;
    const posted = page.locator('li.comment').getByText(text, { exact: true }).first();
    const like = page.locator('.ratio-wrapper .button-like').first();
    // The like count, read from its digits; a zero reads `translateY(0%)`.
    const likes = async () => {
      await visible(like.locator('.digit-stack'));
      const digits = await like
        .locator('.digit-stack')
        .evaluateAll((stacks) => stacks.map((stack) => -/translateY\((-?\d+)%\)/.exec(stack.style.transform)[1] / 10));
      return Number(digits.join(''));
    };
    const follows = (data) => JSON.parse(data.data ?? data.body).find((item) => item['channel-id'] === channelId);
    await page.goto('about:blank');
    await goto('$/id/' + legacy.locator);
    await visible(page.locator('.card__title, h1').filter({ hasText: legacy.title }));
    await attempt('comment', async () => {
      await page.locator('textarea#create__comment').first().fill(text);
      await page.locator('form.comment-create').getByRole('button', { name: 'Comment', exact: true }).click();
      const saved = await stored('odysee-comment@1.0');
      assert.equal(saved.data['claim-id'], claimId);
      assert.equal(saved.data.author, account.id);
      assert.equal(saved.data.body, text);
      await visible(posted);
      evidence.comment = { item: saved.id, reference: (await referenceTo(saved.id)).id, 'claim-id': claimId };
    });
    await attempt('like', async () => {
      // Other accounts on this node may like the same video.
      evidence.likesBefore = await likes();
      await like.click();
      const saved = await latest('odysee-reaction@1.0', (data) => data.reaction === 'like', 'like');
      assert.equal(saved.data.target, claimId);
      assert.equal(saved.data.subject, 'content');
      const reference = await referenceTo(saved.id);
      assert.equal(reference.data['reference-type'], 'odysee-reaction');
      assert.equal(reference.data.target, claimId);
      assert.equal(reference.data.subject, 'content');
      await expect(like).toHaveClass(/button--fire/);
      evidence.like = { item: saved.id, reference: reference.id, target: claimId };
    });
    await attempt('follow', async () => {
      await page.getByTitle('Follow this channel', { exact: true }).first().click();
      const list = await latest('odysee-subscription@1.0', (data) => follows(data), 'follow');
      assert.equal(follows(list.data)['notifications-disabled'], true);
      const set = await committed(
        (write) => write.reference && json(write)['reference-value'] === list.id,
        'follow reference'
      );
      // The account's follows were set by the follow step, else this inits them.
      const init = { id: set.data['reference-id'] || set.id, type: 'application/json' };
      await readBack(init, current);
      assert.equal((await head({ ...init, data: json(init) })).id, set.id);
      evidence.follow = { item: list.id, reference: init.id, set: set.id, 'channel-id': channelId };
    });
    await attempt('playlist', async () => {
      await page.getByTitle('Add this video to a playlist', { exact: true }).first().click();
      await button('New Playlist').click();
      await page.locator('input[name="new_collection"]').fill(name);
      await page.locator('label[for="new_collection_public"]').click();
      await expect(page.locator('#new_collection_public')).toBeChecked();
      await page.getByTitle('Confirm', { exact: true }).click();
      const saved = await stored('odysee-playlist@1.0');
      assert.deepEqual(JSON.parse(saved.data['items-json']), [claimId]);
      evidence.playlist = { item: saved.id, reference: (await referenceTo(saved.id)).id, items: [claimId] };
      await button('Done').click();
    });
    await reload();
    await attempt('comment after reload', async () => {
      await visible(posted);
      await posted.scrollIntoViewIfNeeded();
      evidence.commentAfterReload = await posted.innerText();
    });
    await attempt('like after reload', async () => {
      await expect(like).toHaveClass(/button--fire/, { timeout: 20000 });
      await expect.poll(likes).toBe(evidence.likesBefore + 1);
      evidence.likesAfterReload = await likes();
    });
    await screenshot('13-legacy-video');
    await attempt('follow after reload', async () => {
      await goto('$/following/manage');
      await reload();
      const followed = page.locator('.claim-preview__wrapper[data-hyperbeam-claim-id="' + channelId + '"]').first();
      await visible(followed);
      evidence.followed = await followed.getAttribute('data-hyperbeam-claim-uri');
      await page.goto('about:blank');
      await goto(evidence.followed.replace(/^lbry:\/\//, '').replace('#', ':'));
      await reload();
      await visible(page.locator('.channel__quick-actions').getByTitle('Unfollow this channel', { exact: true }));
    });
    await attempt('following feed', async () => {
      await goto('$/following');
      await reload();
      const video = page.locator(videoTile + '[data-hyperbeam-signing-channel-id="' + channelId + '"]').first();
      await visible(video);
      evidence.feed = await video.getAttribute('data-hyperbeam-immutable-id');
      const query = current.network.findLast(
        (r) => r.url === origin + '/~search-index@1.0/query' && r.body?.where?.includes(channelId)
      );
      assert(query, 'Missing Following query for ' + channelId);
      evidence.feedWhere = JSON.parse(query.body.where);
    });
    await attempt('playlist after reload', async () => {
      assert(evidence.playlist, 'No legacy playlist');
      await goto('$/playlist/' + evidence.playlist.reference);
      await reload();
      await visible(page.locator('.claim-preview__wrapper[data-hyperbeam-claim-id="' + claimId + '"]:visible').first());
      evidence.playlistAfterReload = claimId;
    });
  });

  await step('playlist', async (evidence) => {
    // A playlist names a legacy claim by its claim ID and an upload by its
    // reference ID, and keeps both across a reload.
    assert(legacy && upload, 'Needs a legacy claim from search and an upload');
    const name = 'Playlist ' + stamp;
    const add = page.getByTitle('Add this video to a playlist', { exact: true }).first();
    await page.goto('about:blank');
    await goto('$/id/' + legacy.locator);
    await visible(page.locator('.card__title, h1').filter({ hasText: legacy.title }));
    evidence.claimPage = page.url();
    await add.click();
    await button('New Playlist').click();
    await page.locator('input[name="new_collection"]').fill(name);
    await page.locator('label[for="new_collection_public"]').click();
    await expect(page.locator('#new_collection_public')).toBeChecked();
    await page.getByTitle('Confirm', { exact: true }).click();
    const first = await stored('odysee-playlist@1.0');
    assert.deepEqual(JSON.parse(first.data['items-json']), [legacy.claimId]);
    const reference = await referenceTo(first.id);
    await nativePage();
    await add.click();
    await page.locator('.collection-select__item', { hasText: name }).locator('label').click();
    const second = await committed(
      (write) => write.kind === 'odysee-playlist@1.0' && write.id !== first.id,
      'second playlist snapshot'
    );
    const items = JSON.parse(second.data['items-json']);
    assert.equal(items.length, 2);
    assert.equal(items[0], legacy.claimId);
    assert.equal(items[1], upload.id);
    assert.equal((await setOf(reference.id)).data['reference-value'], second.id);
    evidence.items = items;
    evidence.playlist = reference.id;
    await button('Done').click();
    await goto('$/playlist/' + reference.id);
    await reload();
    const tile = (attribute, value) =>
      page.locator('.claim-preview__wrapper[' + attribute + '="' + value + '"]:visible').first();
    await visible(tile('data-hyperbeam-claim-id', legacy.claimId));
    await visible(tile('data-hyperbeam-claim-id', upload.id));
    evidence.reloaded = await page.locator('.claim-preview__wrapper:visible').count();
  });

  await step('channel-listing', async (evidence) => {
    // A page channel's listing asks the index for what the channel's owner
    // committed, by the committer URI the node gives its commitments.
    assert(account && upload, 'Needs a channel and an upload');
    const queries = () =>
      current.network.filter(
        (r) =>
          r.url === origin + '/~search-index@1.0/query' &&
          JSON.parse(r.body?.where || '{}')['channel-id'] === account.id &&
          r.reply
      );
    const listing = () =>
      queries().findLast(
        (r) => JSON.stringify(JSON.parse(r.body.where)) === JSON.stringify({ 'channel-id': account.id })
      );
    await page.goto('about:blank');
    await goto('@' + handle + ':' + account.id);
    await visible(page.locator('.claim-preview__wrapper[data-hyperbeam-claim-id="' + upload.id + '"]:visible'));
    await expect.poll(listing, { timeout: 20000, message: 'Missing channel listing query' }).toBeTruthy();
    for (const query of queries()) assert.equal(query.body.signer, account.signer);
    const { body, status, reply } = listing();
    assert.equal(status, 200);
    evidence.request = body;
    evidence.hits = reply.ids;
    assert(reply.ids.includes(upload.item.id) || reply.ids.includes(upload.id), 'Upload missing from the index');
  });

  await step('views', async (evidence) => {
    // Start a fresh visit without a floating player from the previous route.
    await page.goto('about:blank');
    await nativePage();
    const count = page
      .locator('.file__viewdate .media__subtitle--centered')
      .filter({ hasText: /[\d,]+ views?/ })
      .first();
    const read = async () => {
      await visible(count);
      return Number((await count.innerText()).replace(/[^\d]/g, ''));
    };
    await play(evidence, upload.item.id);
    await attempt('initial count', async () => {
      evidence.initial = await read();
    });
    await screenshot('12-before');
    await page.waitForFunction(
      ({ src, time }) =>
        [...document.querySelectorAll('video')].some(
          (v) => v.currentSrc === src && v.currentTime - time >= 32 && !v.paused
        ),
      evidence.before,
      { timeout: 50000 }
    );
    evidence.watched = await page
      .locator('video[src^="blob:"]:visible')
      .first()
      .evaluate((v) => v.currentTime);
    await screenshot('12-watched');
    const url = origin + '/~views@1.0/view-count';
    await attempt('aggregate', async () => {
      const aggregate = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ ids: [upload.id] }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      current.network.push({
        method: 'POST',
        url,
        status: aggregate.status,
        source: 'readback',
        reply: await aggregate.text(),
      });
      assert(aggregate.ok, 'Count readback returned HTTP ' + aggregate.status);
    });
    await reload();
    evidence.afterReload = await read();
    assert(evidence.afterReload > evidence.initial, 'Displayed view count did not increase');
  });

  await step('upload-delete', async (evidence) => {
    // A delete is a signed tombstone naming the reference and a set to it.
    // The items and media stay readable by their IDs; nothing lists them.
    await page.goto('about:blank');
    await nativePage();
    evidence.reference = upload.id;
    evidence.before = (await head(upload)).reference_value;
    assert.equal(evidence.before, upload.item.id);
    await page.locator('.media__actions').getByTitle('Remove from your library', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 60000 });
    const tombstone = await committed((write) => json(write).state === 'deleted', 'tombstone');
    assert.equal(tombstone.data['reference-id'], upload.id);
    assert.equal(tombstone.signer, upload.signer);
    const set = await setOf(upload.id);
    assert.equal(set.data['reference-value'], tombstone.id);
    assert.equal(set.signer, upload.signer);
    evidence.after = (await head(upload)).reference_value;
    assert.equal(evidence.after, tombstone.id);
    evidence.set = set.id;
    await page.goto('about:blank');
    await goto('$/id/' + upload.id);
    await reload();
    await visible(page.getByText('No Content Found', { exact: true }));
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    // Every version is still a hit in the index; none is listed.
    const word = steps.find((s) => s.name === 'upload-edit')?.evidence.word;
    assert(word, 'Needs the edited upload');
    const versions = [upload.id, ...writes().flatMap((w) => (w.kind === 'video' ? [w.id] : []))];
    evidence.hits = await searched(word);
    assert(!evidence.hits.some((uri) => versions.some((id) => uri.includes(id))), 'Search still lists the upload');
    await expect(page.locator('.search .claim-preview__wrapper:visible').filter({ hasText: title })).toHaveCount(0);
  });

  await step('sign-out', async (evidence) => {
    await profile.click();
    await signOut.click();
    const loggedOut = page.locator('.header__authButtons');
    await visible(loggedOut);
    await reload();
    await expect(loggedOut).toContainText('Log In', { timeout: 20000 });
    await expect(loggedOut).toContainText('Sign Up');
    assert(!(await profile.isVisible()));
    evidence.activeAccountGone = await page.evaluate(() => localStorage.getItem('hyperbeam-account') === null);
    assert(evidence.activeAccountGone);
  });

  if (uploadSearch) {
    const { checkUploadSearch } = await import('./upload-search.mjs');
    // Chromium in single-process mode cannot open a second isolated context.
    const reader = await chromium.launch(launchOptions);
    try {
      const viewer = await reader.newPage(contextOptions);
      await checkUploadSearch({
        step,
        attempt,
        page,
        viewer,
        home,
        origin,
        goto,
        committed,
        setOf,
        screenshot,
        account,
        upload,
      });
    } finally {
      await reader.close();
    }
  }
} finally {
  closing = true;
  await cdp.send('Fetch.disable').catch((error) => {
    if (!page.isClosed()) current.errors.push(error.message);
  });
  await context.close();
  await browser.close();
  await Promise.allSettled(pending);
  for (const step of steps) save(step.file + '.json', step);
  const report = {
    home,
    handle,
    title,
    hosts: hosts(steps.flatMap((s) => s.network)),
    balances: await bundler?.balances(),
    writes: writes(),
    passed: steps.filter((s) => !s.errors.length).length,
    steps: steps.map(({ file, evidence, errors }) => ({ file, evidence, errors })),
  };
  save('report.json', report);
  const expected = legacyOnly ? 1 : videoOnly ? 3 : uploadSearch ? 6 : 18;
  console.log(report.passed + '/' + expected + ' passed', report.hosts);
  if (report.passed !== expected) process.exitCode = 1;
}
