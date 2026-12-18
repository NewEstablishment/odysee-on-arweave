// Helpers that drive the real PermawebOS wallet, as the unpacked extension or
// the hosted web wallet, in Playwright's Chromium. Everything they start
// listens on loopback, on ports 19760-19769, and stops with `stop()`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { chromium } from 'playwright';
import { DataItem } from 'warp-arbundles';

export const PERMAWEBOS_DIR = path.resolve(
  process.env.PERMAWEBOS_DIR || path.join(import.meta.dirname, '../../../../../permawebos')
);
export const EXTENSION_DIR = path.join(PERMAWEBOS_DIR, 'platforms/web/extension/dist/chrome');
const SDK_DIR = path.join(PERMAWEBOS_DIR, 'platforms/web/package/dist');
const CLIENT_DIR = path.join(import.meta.dirname, 'client');
const ARWEAVE_BUNDLE = path.join(import.meta.dirname, '../../../node_modules/arweave/bundles/web.bundle.min.js');

export const PORTS = { client: 19760, bundler: 19761, gateway: 19762, wallet: 19763 };
export const CLIENT_ORIGIN = `http://localhost:${PORTS.client}`;
// A different site from the client, as a hosted wallet is in production.
export const WALLET_ORIGIN = `http://127.0.0.1:${PORTS.wallet}`;
export const BUNDLER_URL = `http://127.0.0.1:${PORTS.bundler}`;
export const GATEWAY_URL = `http://127.0.0.1:${PORTS.gateway}`;
export const GATEWAY = { protocol: 'http', host: '127.0.0.1', port: PORTS.gateway };
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

// Keys

export function generateRsaKeyfile() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 4096, publicExponent: 65537 });
  return privateKey.export({ format: 'jwk' });
}

export const rsaAddress = (n) => b64url(sha256(Buffer.from(n, 'base64url')));

export function generateSecp256k1Key() {
  const secret = secp256k1.utils.randomSecretKey();
  const compressed = secp256k1.getPublicKey(secret, true);
  return {
    secret,
    hex: '0x' + Buffer.from(secret).toString('hex'),
    jwk: secp256k1Jwk(secret),
    publicKey: b64url(compressed),
    address: b64url(sha256(compressed)),
  };
}

// A secp256k1 key as the EC JWK a wallet's importKey takes.
export function secp256k1Jwk(secret) {
  const point = secp256k1.getPublicKey(secret, false);
  return {
    kty: 'EC',
    crv: 'secp256k1',
    x: b64url(point.subarray(1, 33)),
    y: b64url(point.subarray(33)),
    d: b64url(secret),
  };
}

export const secp256k1Address = (compressedPublicKey) => b64url(sha256(Buffer.from(compressedPublicKey, 'base64url')));

// ANS-104

// Verifies a signed data item on its own: an Arweave RSA-PSS signature with
// warp-arbundles, or an Ethereum one (EIP-191 `personal_sign` of the deep hash).
export async function verifyItem(bytes) {
  const raw = Buffer.from(bytes);
  const item = new DataItem(raw);
  const type = item.signatureType;
  let valid;
  let compressedOwner;
  if (type === 1) {
    valid = await DataItem.verify(raw);
  } else if (type === 3) {
    const message = new Uint8Array(await item.getSignatureData());
    const signature = new Uint8Array(item.rawSignature);
    const owner = new Uint8Array(item.rawOwner);
    const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${message.length}`);
    const digest = keccak_256(Buffer.concat([prefix, message]));
    const recovery = signature[64] - 27;
    const parsed = secp256k1.Signature.fromBytes(signature.subarray(0, 64), 'compact');
    const key = parsed.addRecoveryBit(recovery).recoverPublicKey(digest);
    compressedOwner = b64url(Uint8Array.of(2 + (owner[64] % 2), ...owner.subarray(1, 33)));
    valid = owner[0] === 4 && !parsed.hasHighS() && b64url(key.toBytes(true)) === compressedOwner;
  } else {
    valid = false;
  }
  return {
    id: await item.id,
    valid,
    type,
    owner: item.owner,
    // RSA: the address. secp256k1: SHA-256 of the 65-byte owner, not the wallet's address.
    ownerAddress: b64url(sha256(item.rawOwner)),
    compressedOwner,
    target: item.target,
    anchor: item.anchor,
    tags: item.tags,
    data: item.rawData,
  };
}

// The ANS-104 binary bundle of signed items.
export function bundleItems(items) {
  const raws = items.map((bytes) => Buffer.from(bytes));
  const long = (value) => {
    const out = Buffer.alloc(32);
    out.writeBigUInt64LE(BigInt(value));
    return out;
  };
  const headers = raws.map((raw) => Buffer.concat([long(raw.length), sha256(new DataItem(raw).rawSignature)]));
  return Buffer.concat([long(raws.length), ...headers, ...raws]);
}

export function unbundleItems(bundle) {
  const buf = Buffer.from(bundle);
  const count = Number(buf.readBigUInt64LE(0));
  let offset = 32 + count * 64;
  const items = [];
  for (let index = 0; index < count; index++) {
    const header = 32 + index * 64;
    const size = Number(buf.readBigUInt64LE(header));
    const id = b64url(buf.subarray(header + 32, header + 64));
    items.push({ id, bytes: buf.subarray(offset, offset + size) });
    offset += size;
  }
  assert.equal(offset, buf.length, 'The bundle has bytes after its last item');
  return items;
}

// ECIES-secp256k1 as PermawebOS's integration guide specifies it, written
// here from that text alone, to check the wallet from outside.
const eciesInfo = (label) => Buffer.from('permawebos:dapp-ecies:v1:' + label);

async function hkdf(ikm, salt, info) {
  const { hkdf: nodeHkdf } = await import('node:crypto');
  return new Promise((resolve, reject) =>
    nodeHkdf('sha256', ikm, salt, info, 32, (error, key) => (error ? reject(error) : resolve(Buffer.from(key))))
  );
}

export async function eciesEncrypt(publicKey, plaintext, label) {
  const { createCipheriv } = await import('node:crypto');
  const ephemeral = secp256k1.utils.randomSecretKey();
  const E = secp256k1.getPublicKey(ephemeral, true);
  const shared = secp256k1.getSharedSecret(ephemeral, Buffer.from(publicKey, 'base64url'), true).subarray(1);
  const key = await hkdf(shared, E, eciesInfo(label));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([E, iv, ct]);
}

export async function eciesDecrypt(secret, sealed, label) {
  const { createDecipheriv } = await import('node:crypto');
  const buf = Buffer.from(sealed);
  const E = buf.subarray(0, 33);
  const iv = buf.subarray(33, 45);
  const body = buf.subarray(45, buf.length - 16);
  const tag = buf.subarray(buf.length - 16);
  const shared = secp256k1.getSharedSecret(secret, E, true).subarray(1);
  const decipher = createDecipheriv('aes-256-gcm', await hkdf(shared, E, eciesInfo(label)), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

// RSA-OAEP (SHA-256) with PermawebOS's app label prefix.
export const oaepLabel = (label = '') => Buffer.from('permawebos:dapp-oaep:v1:' + label);

export async function rsaOaepEncrypt(jwk, plaintext, label) {
  const { createPublicKey, publicEncrypt, constants } = await import('node:crypto');
  const key = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: oaepLabel(label) },
    plaintext
  );
}

export async function rsaOaepDecrypt(jwk, sealed, label) {
  const { createPrivateKey, privateDecrypt, constants } = await import('node:crypto');
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  return privateDecrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: oaepLabel(label) },
    sealed
  );
}

// Servers

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const close = (server) => new Promise((resolve) => server.close(() => resolve()));

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': '*',
  'access-control-allow-private-network': 'true',
};

// A bundler that answers as an ANS-104 uploader: 404 for the HyperBEAM probe
// (`/~meta@1.0/info/address`), so the wallet picks `<url>/v1/tx`, and 200
// `{"id"}` for each upload, which it keeps.
export async function startBundlerSink(port = PORTS.bundler) {
  const requests = [];
  const uploads = [];
  const server = createServer(async (request, response) => {
    const body = await readBody(request);
    const entry = {
      at: new Date().toISOString(),
      method: request.method,
      path: request.url,
      contentType: request.headers['content-type'],
      origin: request.headers.origin,
      bytes: body.length,
    };
    requests.push(entry);
    if (request.method === 'OPTIONS') {
      response.writeHead(204, CORS).end();
      return;
    }
    const url = new URL(request.url, 'http://sink');
    if (request.method === 'POST' && /^\/(v1\/tx|tx|~bundler@1\.0\/(item|tx))\/?$/.test(url.pathname)) {
      try {
        const id = await new DataItem(body).id;
        uploads.push({ ...entry, id, body });
        entry.id = id;
        response.writeHead(200, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify({ id }));
      } catch (error) {
        entry.error = String(error);
        response.writeHead(400, CORS).end('Not an ANS-104 data item');
      }
      return;
    }
    response.writeHead(404, CORS).end('Not found');
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${port}`, requests, uploads, stop: () => close(server) };
}

// A gateway that knows nothing and keeps whatever is posted to it.
export async function startGatewaySink(port = PORTS.gateway) {
  const requests = [];
  const posts = [];
  const server = createServer(async (request, response) => {
    const body = await readBody(request);
    const url = new URL(request.url, 'http://sink');
    requests.push({ at: new Date().toISOString(), method: request.method, path: url.pathname, bytes: body.length });
    if (request.method === 'OPTIONS') return response.writeHead(204, CORS).end();
    const text = (status, value, type = 'text/plain') =>
      response.writeHead(status, { ...CORS, 'content-type': type }).end(value);
    if (request.method === 'POST' && url.pathname === '/tx') {
      posts.push({ path: url.pathname, body });
      return text(200, 'OK');
    }
    if (request.method === 'POST' && url.pathname === '/graphql') {
      return text(
        200,
        JSON.stringify({ data: { transactions: { edges: [], pageInfo: { hasNextPage: false } } } }),
        'application/json'
      );
    }
    if (url.pathname === '/info') {
      return text(200, JSON.stringify({ network: 'arweave.N.1', height: 1, current: '' }), 'application/json');
    }
    if (url.pathname === '/tx_anchor') return text(200, b64url(sha256(Buffer.from('anchor'))));
    if (url.pathname.startsWith('/price/')) return text(200, '0');
    if (/^\/wallet\/[^/]+\/balance$/.test(url.pathname)) return text(200, '0');
    if (/^\/wallet\/[^/]+\/last_tx$/.test(url.pathname)) return text(200, '');
    return text(404, 'Not found');
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${port}`, requests, posts, stop: () => close(server) };
}

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

// The test page, the web-wallet SDK's built ESM under /sdk/ and arweave-js
// under /vendor/arweave.js.
export async function startClientServer(port = PORTS.client) {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://client');
    let file;
    if (pathname === '/' || pathname === '/index.html') file = path.join(CLIENT_DIR, 'index.html');
    else if (pathname === '/vendor/arweave.js') file = ARWEAVE_BUNDLE;
    else if (pathname.startsWith('/sdk/')) file = path.join(SDK_DIR, path.normalize(pathname.slice(5)));
    else file = path.join(CLIENT_DIR, path.normalize(pathname));
    if (!file.startsWith(CLIENT_DIR) && !file.startsWith(SDK_DIR) && file !== ARWEAVE_BUNDLE) file = null;
    if (!file || !existsSync(file)) return response.writeHead(404).end('Not found');
    response
      .writeHead(200, {
        'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      })
      .end(readFileSync(file));
  });
  await listen(server, port);
  return { url: `http://localhost:${port}`, stop: () => close(server) };
}

function spawnVite(args, { env = {}, log } = {}) {
  const child = spawn(path.join(PERMAWEBOS_DIR, 'node_modules/.bin/vite'), args, {
    cwd: PERMAWEBOS_DIR,
    env: { ...process.env, ...env, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  const collect = (chunk) => {
    output += chunk;
    log?.(String(chunk));
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    process.kill(-child.pid, 'SIGTERM');
    await Promise.race([exited, delay(5000)]);
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
  };
  return { child, exited, stop, output: () => output };
}

// PermawebOS's production web build (`npm run build:web`'s command) with the
// client origins it allows, written to `outDir` so the repository's own
// `platforms/web/dist` is left alone.
export async function buildHostedWallet({ outDir, clientOrigins = [CLIENT_ORIGIN], log } = {}) {
  const vite = spawnVite(
    ['build', '--config', 'platforms/web/common/vite.config.ts', '--outDir', outDir, '--emptyOutDir'],
    { env: { VITE_WEB_WALLET_ALLOWED_ORIGINS: clientOrigins.join(',') }, log }
  );
  const code = await vite.exited;
  if (code !== 0) throw new Error('The hosted wallet build failed:\n' + vite.output());
  assert.ok(existsSync(path.join(outDir, 'html/approval.html')), 'The build has no approval page');
  return outDir;
}

// Serves a hosted wallet build as a deployment should: the response headers
// of PermawebOS's docs/integration/wallet-security-headers.example, with
// `frame-ancestors` naming the client origins.
export async function startHostedWallet({ dir, port = PORTS.wallet, clientOrigins = [CLIENT_ORIGIN] }) {
  const security = {
    'content-security-policy': `frame-ancestors 'self' ${clientOrigins.join(' ')}; object-src 'none'; base-uri 'self'`,
    'permissions-policy':
      'camera=(self), geolocation=(), microphone=(), payment=(), hid=(self), usb=(self), clipboard-write=(self), storage-access=(self)',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  };
  const server = createServer((request, response) => {
    let { pathname } = new URL(request.url, 'http://wallet');
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.join(dir, path.normalize(decodeURIComponent(pathname)));
    if (!file.startsWith(dir + path.sep) || !existsSync(file)) return response.writeHead(404).end('Not found');
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    response
      .writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...(type === 'text/html' ? security : {}) })
      .end(readFileSync(file));
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${port}`, stop: () => close(server) };
}

// The hosted wallet as `npm run dev:web` serves it: fetches its approval page
// and the script that page loads.
export async function probeDevServerApproval({ port = PORTS.wallet, clientOrigins = [CLIENT_ORIGIN] } = {}) {
  const url = `http://127.0.0.1:${port}`;
  const vite = spawnVite(
    ['--config', 'platforms/web/common/vite.config.ts', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { env: { VITE_WEB_WALLET_ALLOWED_ORIGINS: clientOrigins.join(',') } }
  );
  try {
    const deadline = Date.now() + 60_000;
    let page;
    while (Date.now() < deadline && !page) {
      if (vite.child.exitCode !== null) throw new Error('The dev server exited:\n' + vite.output());
      page = await fetch(url + '/html/approval.html', { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!page) await delay(300);
    }
    assert.ok(page, 'The dev server did not start');
    const html = await page.text();
    const src = [...html.matchAll(/<script type="module" src="([^"]+)"/g)]
      .map(([, value]) => value)
      .find((value) => !value.startsWith('/@vite/'));
    const script = new URL(src, url + '/html/approval.html');
    // As the browser asks for a module script.
    const response = await fetch(script, { headers: { accept: '*/*', 'sec-fetch-dest': 'script' } });
    return {
      page: { url: url + '/html/approval.html', status: page.status },
      script: { src, url: script.href, status: response.status, type: response.headers.get('content-type') },
    };
  } finally {
    await vite.stop();
  }
}

// Browsers

const browserArgs = ['--no-first-run', '--no-default-browser-check'];
// Playwright turns the popup blocker off. A browser has it on, so a window the
// wallet opens outside a user gesture is blocked here as it would be there.
const ignoreDefaultArgs = ['--disable-popup-blocking'];

// Watches every request the browser makes, the extension's service worker
// included, and refuses any that would leave loopback.
async function guardNetwork(context) {
  const offLoopback = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!/^https?:$/.test(url.protocol) || LOOPBACK.has(url.hostname)) return route.fallback();
    offLoopback.push({
      at: new Date().toISOString(),
      method: route.request().method(),
      url: url.origin + url.pathname,
    });
    return route.abort('blockedbyclient');
  });
  return offLoopback;
}

export async function launchExtension({ profileDir, extensionDir = EXTENSION_DIR, headless = true }) {
  assert.ok(existsSync(path.join(extensionDir, 'manifest.json')), 'Build the extension: npm run build:extension');
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless,
    viewport: { width: 1280, height: 860 },
    ignoreDefaultArgs,
    args: [...browserArgs, `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  const offLoopback = await guardNetwork(context);
  let [worker] = context.serviceWorkers();
  worker ??= await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  return { context, extensionId, worker, offLoopback };
}

export async function launchBrowser({ profileDir, headless = true }) {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless,
    viewport: { width: 1280, height: 860 },
    ignoreDefaultArgs,
    args: browserArgs,
  });
  const offLoopback = await guardNetwork(context);
  return { context, offLoopback };
}

// Records each page the context opens, so a step can say no window opened.
export function watchPages(context) {
  const opened = [];
  context.on('page', (page) => opened.push({ at: Date.now(), url: page.url(), page }));
  return {
    opened,
    since(mark) {
      return opened.slice(mark).map(({ page }) => page.url());
    },
    mark: () => opened.length,
  };
}

// Wallet UI. The extension's tab and the hosted wallet's top-level windows
// render the same application, so these work on either.

async function settle(page) {
  await page.waitForLoadState('domcontentloaded');
  await page
    .locator('#permawebos-splash')
    .waitFor({ state: 'detached', timeout: 30_000 })
    .catch(() => {});
}

// Imports `keyfile` through "I already have a wallet" > "Open file", with a
// password, as a user would.
export async function importKeyfileInUi(page, { keyfile, password }) {
  await settle(page);
  const openFile = page.getByRole('button', { name: 'Open file', exact: true });
  const start = page.getByRole('button', { name: 'I already have a wallet', exact: true });
  // The hosted wallet's import window opens on the import screen.
  await openFile.or(start).first().waitFor({ timeout: 30_000 });
  if (!(await openFile.isVisible())) await start.click();
  const chooser = page.waitForEvent('filechooser');
  await openFile.click();
  await (
    await chooser
  ).setFiles({ name: 'keyfile.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(keyfile)) });
  await choosePassword(page, password);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('heading', { name: "What's new" }).waitFor({ timeout: 60_000 });
}

async function choosePassword(page, password) {
  await page.getByRole('button', { name: 'Password', exact: true }).click();
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
  await page.getByRole('textbox', { name: 'Repeat password', exact: true }).fill(password);
}

async function openSettings(page, section) {
  await settle(page);
  const settings = page.getByRole('heading', { name: 'Settings', level: 1 });
  // The hosted wallet's settings window opens on its settings.
  if (!(await settings.isVisible())) {
    await page.getByRole('button', { name: 'Wallet actions', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await settings.waitFor();
  await page.getByRole('button', { name: section, exact: true }).click();
  await page.getByRole('heading', { name: section, level: 1 }).waitFor();
}

// Network settings: the Arweave gateway and the Bundler URL.
export async function setNetworkInUi(page, { gatewayUrl, bundlerUrl, screenshot }) {
  await openSettings(page, 'Network');
  const gateway = page.getByRole('textbox', { name: 'Arweave gateway endpoint', exact: true });
  const bundler = page.getByRole('textbox', { name: 'Bundler URL', exact: true });
  await gateway.fill(gatewayUrl);
  await bundler.fill(bundlerUrl);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // "Where requests go" lists the saved routes.
  const uploads = page.getByRole('term').filter({ hasText: 'Permanent uploads' });
  await page.getByRole('definition').filter({ hasText: bundlerUrl }).first().waitFor({ timeout: 15_000 });
  const routes = Object.fromEntries(
    await Promise.all(
      (await page.getByRole('term').all()).map(async (term) => [
        await term.innerText(),
        await term.locator('xpath=following-sibling::*[1]').innerText(),
      ])
    )
  );
  if (screenshot) await uploads.scrollIntoViewIfNeeded().then(() => page.screenshot({ path: screenshot }));
  const saved = { gateway: await gateway.inputValue(), bundler: await bundler.inputValue(), routes };
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  return saved;
}

// The "All apps" defaults, which a new connection takes. Sets the signing
// mode to "Auto while unlocked" if it is not that already.
export async function ensureAutoSignInUi(page, { screenshot } = {}) {
  await openSettings(page, 'All apps');
  const summary = () => page.getByRole('main').innerText();
  const isAuto = (text) => /Signing mode\s*Auto while unlocked/.test(text);
  let changed = false;
  if (!isAuto(await summary())) {
    const defaults = page.getByRole('switch', { name: 'Use default settings', exact: true });
    if (await defaults.isChecked()) await defaults.click();
    await page.getByRole('button', { name: 'Signing mode', exact: true }).click();
    await page.getByRole('option', { name: 'Auto approve', exact: true }).click();
    changed = true;
  }
  await page.waitForFunction(() => /Signing mode\s*Auto while unlocked/.test(document.querySelector('main').innerText));
  const after = await summary();
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
  const read = (label) => after.match(new RegExp(label + '\\s*([^\\n]+)'))?.[1].trim();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  return {
    changed,
    signingMode: read('Signing mode'),
    autoSignTransfers: read('Auto-sign transfers'),
    dailyLimit: read('Daily limit'),
    automaticDecryption: read('Automatic decryption'),
  };
}

// Sets up a wallet through the wallet's own screens: imports `keyfile` (a
// new RSA key when none is given) with a password, points the gateway and
// bundler at `gatewayUrl` and `bundlerUrl`, and makes auto-sign the default.
export async function setUpWallet(
  page,
  { password, keyfile = generateRsaKeyfile(), bundlerUrl, gatewayUrl, screenshots = {} }
) {
  await importKeyfileInUi(page, { keyfile, password });
  if (screenshots.home) await page.screenshot({ path: screenshots.home });
  const network = await setNetworkInUi(page, { gatewayUrl, bundlerUrl, screenshot: screenshots.network });
  const signing = await ensureAutoSignInUi(page, { screenshot: screenshots.signing });
  return { network, signing };
}

// Approval windows

const approvalUrl = /\/html\/approval\.html/;

export const isApprovalWindow = (page) => approvalUrl.test(page.url());

// Waits for the wallet's approval window, reads what it shows, saves a
// screenshot, then presses `action` ('Connect', 'Approve' or 'Reject').
export async function approve(context, options = {}) {
  const page = await waitForPage(context, isApprovalWindow, options.timeout);
  return answerApproval(page, options);
}

// Answers an approval window that is already open. A window that closes by
// itself before it asks anything (the wallet answered without asking) comes
// back as `{ selfClosed: true }`.
export async function answerApproval(page, { action = 'Approve', password, screenshot, timeout = 30_000 } = {}) {
  const url = page.url();
  const closed = page.waitForEvent('close', { timeout: timeout + 5000 }).then(
    () => 'closed',
    () => 'open'
  );
  const unlock = page.getByRole('textbox', { name: 'Password', exact: true });
  const button = page.getByRole('button', { name: action, exact: true });
  const asking = () =>
    Promise.race([button.waitFor({ timeout }), unlock.waitFor({ timeout })]).then(
      () => 'asking',
      () => 'silent'
    );
  if ((await Promise.race([closed, asking()])) !== 'asking' || page.isClosed()) return { url, selfClosed: true };
  try {
    if (password && (await unlock.isVisible())) {
      await unlock.fill(password);
      await page
        .getByRole('button', { name: /^(Unlock|Continue)/ })
        .first()
        .click();
      await button.waitFor({ timeout });
    }
    const shown = await page.locator('body').innerText();
    // Addresses show shortened; the whole value is the element's title.
    const identifiers = await page.locator('[title]').evaluateAll((nodes) => nodes.map((node) => node.title));
    if (screenshot) {
      await page.setViewportSize({ width: 480, height: 720 });
      await page.screenshot({ path: screenshot, fullPage: true });
    }
    await button.click();
    await closed;
    return { url, shown, identifiers, answered: action };
  } catch (error) {
    if (page.isClosed()) return { url, selfClosed: true };
    throw error;
  }
}

export async function waitForPage(context, predicate, timeout = 30_000) {
  const existing = context.pages().find((page) => !page.isClosed() && predicate(page));
  if (existing) return existing;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const page = context.pages().find((candidate) => !candidate.isClosed() && predicate(candidate));
    if (page) return page;
    await context.waitForEvent('page', { timeout: Math.max(1, deadline - Date.now()) }).catch(() => {});
  }
  throw new Error('No window matched');
}
