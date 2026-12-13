import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  REQUEST_INTERVAL_MS,
  arweaveContentTypeForPath,
  bundlerBalance,
  formatPlan,
  formatReport,
  generateWallet,
  publishArweaveManifest,
  resolveBundler,
  signDataItem,
  signHomepage,
  walletAddress,
} from './arweave-manifest.mjs';
import { MANIFEST_CONTENT_TYPE, MANIFEST_ID_REGEX } from './static-manifest.mjs';

const wallet = generateWallet();

// A fake fetch answers at once and has no rate limit to stay under.
const quick = { requestIntervalMs: 0 };

// What a bundler's /graphql answers for a signer's items.
const indexPage = (edges = [], hasNextPage = false) =>
  Response.json({ data: { transactions: { pageInfo: { hasNextPage }, edges } } });

// An ANS-104 verifier written from the specification with node:crypto only, so
// the items are checked by code that shares nothing with the signing library.
function deepHash(chunk) {
  const sha384 = (data) => crypto.createHash('sha384').update(data).digest();
  if (Array.isArray(chunk)) {
    return chunk.reduce(
      (accumulator, item) => sha384(Buffer.concat([accumulator, deepHash(item)])),
      sha384(Buffer.concat([Buffer.from('list'), Buffer.from(String(chunk.length))]))
    );
  }
  return sha384(
    Buffer.concat([sha384(Buffer.concat([Buffer.from('blob'), Buffer.from(String(chunk.length))])), sha384(chunk)])
  );
}

function readAvroTags(bytes) {
  let position = 0;
  const readLong = () => {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[position++];
      value |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return (value >>> 1) ^ -(value & 1);
  };
  const readString = () => {
    const length = readLong();
    position += length;
    return bytes.subarray(position - length, position).toString('utf8');
  };

  const tags = [];
  for (let count = readLong(); count; count = readLong()) {
    for (let index = 0; index < count; index += 1) tags.push({ name: readString(), value: readString() });
  }
  assert.equal(position, bytes.length);
  return tags;
}

function verifyDataItem(raw) {
  assert.equal(raw.readUInt16LE(0), 1, 'signature type 1 is Arweave RSA-PSS');
  const signature = raw.subarray(2, 514);
  const owner = raw.subarray(514, 1026);
  assert.equal(raw[1026], 0, 'no target');
  assert.equal(raw[1027], 0, 'no anchor');
  const tagCount = Number(raw.readBigUInt64LE(1028));
  const tagBytes = Number(raw.readBigUInt64LE(1036));
  const rawTags = raw.subarray(1044, 1044 + tagBytes);
  const data = raw.subarray(1044 + tagBytes);
  const tags = readAvroTags(rawTags);
  assert.equal(tags.length, tagCount);

  const message = deepHash([
    Buffer.from('dataitem'),
    Buffer.from('1'),
    Buffer.from('1'),
    owner,
    Buffer.alloc(0),
    Buffer.alloc(0),
    rawTags,
    data,
  ]);
  const publicKey = crypto.createPublicKey({
    key: { kty: 'RSA', n: owner.toString('base64url'), e: 'AQAB' },
    format: 'jwk',
  });
  const verified = crypto.verify(
    'sha256',
    message,
    {
      key: publicKey,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_AUTO,
    },
    signature
  );

  return {
    verified,
    id: crypto.createHash('sha256').update(signature).digest('base64url'),
    owner: crypto.createHash('sha256').update(owner).digest('base64url'),
    tags,
    data,
  };
}

test('signs the editorial plan and binds the Lua to its ANS-104 ID', async () => {
  const [plan, script] = await signHomepage(wallet);
  const checkedPlan = verifyDataItem(plan.raw);
  const checkedScript = verifyDataItem(script.raw);
  assert.ok(checkedPlan.verified && checkedScript.verified);
  assert.equal(checkedPlan.id, plan.id);
  assert.equal(checkedScript.id, script.id);
  assert.ok(JSON.parse(checkedPlan.data).en.categories);
  assert.deepEqual(checkedScript.tags, [
    { name: 'Content-Type', value: 'application/lua' },
    { name: 'plan', value: plan.id },
    { name: 'category-pool-size', value: '12' },
  ]);
  assert.match(checkedScript.data.toString(), /function homepage\(base, req\)/);
});

async function temporaryBuild(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odysee-arweave-manifest-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, 'assets'), { recursive: true });
  await fs.writeFile(path.join(directory, 'index.html'), '<!doctype html><title>Odysee</title>');
  await fs.writeFile(path.join(directory, 'assets', 'app.js'), 'console.log("odysee")');
  await fs.writeFile(path.join(directory, 'assets', 'app.js.map'), '{"version":3}');
  await fs.writeFile(path.join(directory, 'app-strings.json'), '{"Home":"Home"}');
  await fs.writeFile(path.join(directory, 'big.png'), crypto.randomBytes(2048));
  for (const unused of ['index-web.html', 'index-electron.html', 'sw.js', 'img/tray/tray.png', 'cast/cast.css']) {
    await fs.mkdir(path.dirname(path.join(directory, unused)), { recursive: true });
    await fs.writeFile(path.join(directory, unused), 'not loaded by the static app');
  }
  return directory;
}

test('signs ANS-104 items that verify against the specification', async () => {
  const data = crypto.randomBytes(5000);
  const item = await signDataItem(wallet, data, 'image/png');
  const checked = verifyDataItem(item.raw);

  assert.equal(checked.verified, true);
  assert.equal(checked.id, item.id);
  assert.match(item.id, MANIFEST_ID_REGEX);
  assert.equal(checked.owner, walletAddress(wallet));
  assert.deepEqual(checked.tags, [{ name: 'Content-Type', value: 'image/png' }]);
  assert(checked.data.equals(data));

  const tampered = Buffer.from(item.raw);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(verifyDataItem(tampered).verified, false);
});

test('gives Arweave items their real content types', () => {
  assert.equal(arweaveContentTypeForPath('app-strings.json'), 'application/json');
  assert.equal(arweaveContentTypeForPath('assets/app.js'), 'application/javascript');
  assert.equal(arweaveContentTypeForPath('font/v1/400.woff'), 'font/woff');
});

test('a dry run signs and requests nothing', async (t) => {
  const directory = await temporaryBuild(t);
  const fetchImpl = async () => assert.fail('a dry run must not request anything');

  const report = await publishArweaveManifest({ directory, dryRun: true, fetchImpl });

  assert.equal(report.ephemeralSigner, true);
  assert.equal(report.fileCount, 4);
  assert.equal(report.itemCount, 5);
  assert.equal(report.excludedCount, 6);
  assert.deepEqual(Object.keys(report.manifest.paths), ['app-strings.json', 'assets/app.js', 'big.png', 'index.html']);
  assert.equal(report.uploadUrl, 'https://up.arweave.net/~bundler@1.0/tx');
  assert.equal(report.largest[0].path, 'big.png');

  const text = formatReport(report);
  assert.match(text, /^DRY RUN: nothing was uploaded\./);
  assert.match(text, /Items: 5 \(4 files \+ the path manifest; 6 files excluded\)/);
});

test('uploads every item, then the manifest, to the bundler', async (t) => {
  const directory = await temporaryBuild(t);
  const posted = [];
  const readBack = [];
  let failures = 1;
  let failed;
  const fetchImpl = async (url, options = {}) => {
    if (url === 'https://up.arweave.net/graphql') return indexPage();
    if (options.method !== 'POST') {
      readBack.push(url);
      return new Response('Not Found', { status: 404 });
    }
    assert.equal(url, 'https://up.arweave.net/~bundler@1.0/tx');
    assert.equal(new Headers(options.headers).get('content-type'), 'application/ans104');
    const checked = verifyDataItem(Buffer.from(options.body));
    assert.equal(checked.verified, true);
    if (failures) {
      failures -= 1;
      failed = checked.id;
      return new Response('busy', { status: 503 });
    }
    posted.push(checked);
    return Response.json({ id: checked.id });
  };

  const progress = [];
  const report = await publishArweaveManifest({
    directory,
    jwk: wallet,
    confirmUpload: true,
    concurrency: 2,
    fetchImpl,
    onProgress: (entry) => progress.push(entry),
    ...quick,
  });

  assert.equal(posted.length, 5);
  assert.equal(progress.length, 4);
  // The item the bundler answered 503 for was read back, and posted again
  // because the bundler did not have it.
  assert.deepEqual(readBack, [`https://up.arweave.net/${failed}`]);
  assert.equal(posted.filter((item) => item.id === failed).length, 1);
  assert(posted.every((item) => item.owner === walletAddress(wallet)));

  const manifestItem = posted.at(-1);
  assert.equal(manifestItem.id, report.id);
  assert.deepEqual(manifestItem.tags, [{ name: 'Content-Type', value: MANIFEST_CONTENT_TYPE }]);
  const manifest = JSON.parse(manifestItem.data.toString('utf8'));
  assert.deepEqual(manifest.index, { path: 'index.html' });
  assert.equal(manifest.paths['assets/app.js.map'], undefined);

  const byId = new Map(posted.map((item) => [item.id, item]));
  const index = byId.get(manifest.paths['index.html'].id);
  assert.equal(index.data.toString('utf8'), '<!doctype html><title>Odysee</title>');
  assert.deepEqual(index.tags, [{ name: 'Content-Type', value: 'text/html' }]);
  assert.deepEqual(byId.get(manifest.paths['app-strings.json'].id).tags, [
    { name: 'Content-Type', value: 'application/json' },
  ]);
  const text = formatReport(report);
  assert.match(text, new RegExp(`At the bundler now: https://up.arweave.net/${report.id}/`));
  assert.match(text, new RegExp(`https://arweave.net/${report.id}/`));
});

test('uploads the largest item first and stops at the first refusal', async (t) => {
  const directory = await temporaryBuild(t);
  const posted = [];
  const fetchFor =
    (refuse) =>
    async (url, options = {}) => {
      if (url === 'https://up.arweave.net/graphql') return indexPage();
      const checked = verifyDataItem(Buffer.from(options.body));
      posted.push(checked);
      return refuse ? new Response('too large', { status: 413 }) : Response.json({ id: checked.id });
    };

  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor(true), ...quick }),
    /Bundler returned 413 for big\.png: too large\nStopped before the path manifest, with these 0 of 4 files uploaded\./
  );
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.length, 2048);

  await publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor(false), ...quick });
  assert.equal(posted.length, 6);
  assert.equal(posted[1].data.length, 2048);
});

test("reads the signer's allowance from the bundler's ledger", async () => {
  const fetchFor = (response) => async (url, options) => {
    assert.equal(url, 'https://up.arweave.net/~p4@1.0/balance');
    assert.equal(verifyDataItem(Buffer.from(options.body)).owner, walletAddress(wallet));
    return response();
  };

  const held = () => Response.json({ 'ao-result': 'body', body: 124483 });
  assert.equal(await bundlerBalance({ jwk: wallet, fetchImpl: fetchFor(held) }), 124483);

  const noLedger = () => new Response('No request hook found.', { status: 400 });
  assert.equal(await bundlerBalance({ jwk: wallet, fetchImpl: fetchFor(noLedger) }), undefined);
});

test('keeps an item of the signer only when it reads back with the same type and bytes', async (t) => {
  const directory = await temporaryBuild(t);
  const big = await fs.readFile(path.join(directory, 'big.png'));
  const other = Buffer.alloc(big.length, 1);
  const id = (character) => character.repeat(43);
  const node = (itemId, size, type) => ({
    cursor: itemId,
    node: { id: itemId, data: { size: String(size) }, tags: [{ name: 'Content-Type', value: type }] },
  });
  // a: listed, but the bundler does not serve it. b: another type. c: other
  // bytes. d: this file.
  const pages = [
    [node(id('a'), big.length, 'image/png'), node(id('b'), big.length, 'text/css')],
    [node(id('c'), big.length, 'image/png'), node(id('d'), big.length, 'image/png')],
  ];
  const stored = { [id('b')]: big, [id('c')]: other, [id('d')]: big };
  let queries = [];
  let read = [];
  const posted = [];
  const fetchImpl = async (url, options = {}) => {
    if (url === 'https://up.arweave.net/graphql') {
      queries.push(JSON.parse(options.body).query);
      return indexPage(pages[queries.length - 1], queries.length === 1);
    }
    if (options.method !== 'POST') {
      read.push(url);
      const bytes = stored[url.slice('https://up.arweave.net/'.length)];
      return bytes ? new Response(bytes) : new Response('Not Found', { status: 404 });
    }
    const checked = verifyDataItem(Buffer.from(options.body));
    posted.push(checked);
    return Response.json({ id: checked.id });
  };

  const plans = [];
  const report = await publishArweaveManifest({
    directory,
    jwk: wallet,
    confirmUpload: true,
    fetchImpl,
    onPlan: (plan) => plans.push(formatPlan(plan)),
    ...quick,
  });

  assert.match(queries[0], new RegExp(`owners: \\["${walletAddress(wallet)}"\\], first: 100\\)`));
  assert.match(queries[1], new RegExp(`after: "${id('b')}"`));
  assert.deepEqual(
    read,
    ['a', 'c', 'd'].map((character) => `https://up.arweave.net/${id(character)}`)
  );
  assert.equal(report.manifest.paths['big.png'].id, id('d'));
  assert.equal(report.reusedCount, 1);
  assert.equal(posted.length, 4);
  assert(posted.every((item) => item.data.length !== big.length));
  assert.equal(plans.length, 1);
  assert.match(plans[0], /Unchanged: 1 files keep an item of the signer's that reads back identical/);
  assert.match(plans[0], /To upload: 3 files and the path manifest/);
  assert.match(plans[0], new RegExp(`Bytes: ${report.dataBytes} of file data, ${report.itemBytes} to upload`));
  assert.match(formatReport(report), new RegExp(`^Uploaded: 4 items, ${report.itemBytes} bytes, after 0 s of waiting`));

  // A dry run with the wallet compares too, and posts nothing.
  queries = [];
  read = [];
  const dryRun = await publishArweaveManifest({ directory, jwk: wallet, dryRun: true, fetchImpl, ...quick });
  assert.equal(dryRun.reusedCount, 1);
  assert.equal(read.length, 3);
  assert.equal(posted.length, 4);
  assert.match(formatReport(dryRun), /^DRY RUN: nothing was uploaded\.\n[^]*Unchanged: 1 files keep an item/);
});

test('waits out a 402, then reads the item back before it posts it again', async (t) => {
  const directory = await temporaryBuild(t);
  const held = new Set();
  const posts = [];
  const waits = [];
  // up.arweave.net runs an upload before it charges for it: the first item is
  // taken and answered 402. The second is answered 402 and not taken.
  const answers = ['taken', 'refused'];
  const fetchImpl = async (url, options = {}) => {
    if (url === 'https://up.arweave.net/graphql') return indexPage();
    if (options.method !== 'POST') {
      return held.has(url.slice('https://up.arweave.net/'.length))
        ? new Response('held')
        : new Response('Not Found', { status: 404 });
    }
    const { id } = verifyDataItem(Buffer.from(options.body));
    posts.push({ id, held: held.has(id) });
    const answer = answers.shift();
    if (answer !== 'refused') held.add(id);
    return answer ? new Response('Insufficient funds', { status: 402 }) : Response.json({ id });
  };

  const report = await publishArweaveManifest({
    directory,
    jwk: wallet,
    confirmUpload: true,
    fetchImpl,
    fundsWaitMs: 40,
    onWait: (wait) => waits.push(wait),
    ...quick,
  });

  // Five items, and the refused one a second time: the same signed item.
  assert.equal(posts.length, 6);
  assert.equal(new Set(posts.map((post) => post.id)).size, 5);
  assert.equal(posts[1].id, posts[2].id);
  assert(posts.every((post) => !post.held));
  assert.deepEqual(waits, [
    { ms: 40, reason: 'https://up.arweave.net/~bundler@1.0/tx returned 402' },
    { ms: 40, reason: 'https://up.arweave.net/~bundler@1.0/tx returned 402' },
  ]);
  assert.equal(report.waitedMs, 80);

  // A bundler that never takes the item: the run waits as long as it may,
  // then stops.
  let requests = 0;
  const refuses = async (url) => {
    if (url === 'https://up.arweave.net/graphql') return indexPage();
    if (url === 'https://up.arweave.net/~bundler@1.0/tx') requests += 1;
    return new Response('Insufficient funds', { status: url.endsWith('/tx') ? 402 : 404 });
  };
  await assert.rejects(
    publishArweaveManifest({
      directory,
      jwk: wallet,
      confirmUpload: true,
      fetchImpl: refuses,
      fundsWaitMs: 40,
      maxWaitMs: 100,
      ...quick,
    }),
    /tx returned 402\. Waiting 0\.04 s more would pass the 0\.1 s a run waits in all\nStopped before the path manifest, with these 0 of 4 files uploaded\./
  );
  assert.equal(requests, 3);
});

test('waits as a 429 says, in seconds or as a date, and for growing times when it does not say', async (t) => {
  const directory = await temporaryBuild(t);
  const calls = [];
  const waits = [];
  // The 1st, 3rd, 5th, 6th and 8th requests are refused.
  const refusals = new Map([
    [1, () => ({ 'retry-after': '2' })],
    [3, () => ({ 'retry-after': new Date(Date.now() + 3000).toUTCString() })],
    [5, () => ({})],
    [6, () => ({})],
    [8, () => ({ 'retry-after': '0' })],
  ]);
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body, at: Date.now() });
    const refusal = refusals.get(calls.length);
    if (refusal) return new Response('Rate limit exceeded.', { status: 429, headers: refusal() });
    if (url === 'https://up.arweave.net/graphql') return indexPage();
    return Response.json({ id: verifyDataItem(Buffer.from(options.body)).id });
  };

  await publishArweaveManifest({
    directory,
    jwk: wallet,
    confirmUpload: true,
    fetchImpl,
    onWait: (wait) => waits.push(wait),
    ...quick,
  });

  assert.equal(waits.length, 5);
  assert.equal(waits[0].ms, 2000);
  assert(waits[1].ms > 1000 && waits[1].ms <= 3000);
  assert.equal(waits[2].ms, 1000);
  assert.equal(waits[3].ms, 2000);
  assert.equal(waits[4].ms, 1000);
  assert.equal(waits[0].reason, 'https://up.arweave.net/graphql returned 429');
  assert.equal(waits[1].reason, 'https://up.arweave.net/~bundler@1.0/tx returned 429');

  // A refused request goes again unchanged, the item not signed again, after
  // the wait and not before.
  for (const [index, refused] of [1, 3, 5, 6, 8].entries()) {
    const [first, second] = calls.slice(refused - 1, refused + 1);
    assert.equal(second.url, first.url);
    assert.equal(second.body, first.body);
    assert(second.at - first.at >= waits[index].ms - 5);
  }
  // The index query once, and each of the five items once, went through.
  assert.equal(calls.length, 5 + 6);

  // A wait past what a run may wait stops it before it is made.
  let requests = 0;
  const started = Date.now();
  await assert.rejects(
    publishArweaveManifest({
      directory,
      jwk: wallet,
      confirmUpload: true,
      fetchImpl: async () => {
        requests += 1;
        return new Response('Rate limit exceeded.', { status: 429, headers: { 'retry-after': '7200' } });
      },
      ...quick,
    }),
    /graphql returned 429\. Waiting 7200 s more would pass the 3600 s a run waits in all$/
  );
  assert.equal(requests, 1);
  assert(Date.now() - started < 1000);
});

test('starts no two requests closer than the request interval, a redirected read included', async (t) => {
  const directory = await temporaryBuild(t);
  const big = await fs.readFile(path.join(directory, 'big.png'));
  const id = 'e'.repeat(43);
  const starts = [];
  const urls = [];
  // up.arweave.net answers a read with a redirect to the gateway.
  const fetchImpl = async (url, options = {}) => {
    starts.push(Date.now());
    urls.push(url);
    assert.equal(options.redirect, 'manual');
    if (url === 'https://up.arweave.net/graphql') {
      return indexPage([
        {
          cursor: id,
          node: { id, data: { size: String(big.length) }, tags: [{ name: 'Content-Type', value: 'image/png' }] },
        },
      ]);
    }
    if (url === `https://up.arweave.net/${id}`) {
      return new Response('', { status: 302, headers: { location: `//sandbox.gateway.test/${id}` } });
    }
    if (url === `https://sandbox.gateway.test/${id}`) return new Response(big);
    return Response.json({ id: verifyDataItem(Buffer.from(options.body)).id });
  };

  const report = await publishArweaveManifest({
    directory,
    jwk: wallet,
    confirmUpload: true,
    concurrency: 3,
    requestIntervalMs: 60,
    fetchImpl,
  });

  assert.equal(report.manifest.paths['big.png'].id, id);
  assert.deepEqual(urls.slice(0, 3), [
    'https://up.arweave.net/graphql',
    `https://up.arweave.net/${id}`,
    `https://sandbox.gateway.test/${id}`,
  ]);
  assert.equal(starts.length, 7);
  for (let index = 1; index < starts.length; index += 1) assert(starts[index] - starts[index - 1] >= 55);
  // The default keeps a run under the 300 requests a minute a client may make.
  assert(60_000 / REQUEST_INTERVAL_MS <= 240);
});

// A local stand-in for up.arweave.net. The public bundler's rate limit and
// allowance are not to be provoked on purpose, and no test uploads anything
// to it, so the 429s, the 402s and the dropped connections come from this
// server. Like the bundler, it takes an item before it answers for it.
const STAND_IN_PORT = Number(process.env.BUNDLER_TEST_PORT || 19283);

async function standInBundler(t) {
  const held = new Map();
  const posts = [];
  const requests = [];
  const answers = { POST: [], GET: [] };

  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const answer = request.url === '/graphql' ? undefined : answers[request.method].shift();
    const send = (status, headers, data) => response.writeHead(status, headers).end(data);
    requests.push({ method: request.method, url: request.url, at: Date.now(), status: answer?.status });

    if (answer?.status === 429) return send(429, { 'retry-after': answer.retryAfter }, 'Rate limit exceeded.');
    if (request.url === '/graphql') {
      const owner = /owners: \["([^"]+)"\]/.exec(JSON.parse(body).query)[1];
      const edges = [...held.values()]
        .filter((item) => item.owner === owner)
        .map((item) => ({
          cursor: item.id,
          node: { id: item.id, data: { size: String(item.data.length) }, tags: item.tags },
        }));
      return send(200, { 'content-type': 'application/json' }, await indexPage(edges).text());
    }
    if (request.method === 'GET') {
      const item = held.get(request.url.slice(1));
      return item ? send(200, { 'content-type': item.tags[0].value }, item.data) : send(404, {}, 'Not Found');
    }

    const item = verifyDataItem(body);
    assert.equal(item.verified, true);
    posts.push({ id: item.id, bytes: body.length, held: held.has(item.id) });
    if (!answer?.refuse) held.set(item.id, item);
    if (answer?.drop) return request.socket.destroy();
    if (answer?.status === 402) return send(402, {}, 'Insufficient funds');
    return send(200, { 'content-type': 'application/json' }, JSON.stringify({ id: item.id }));
  });

  await new Promise((resolve, reject) => server.once('error', reject).listen(STAND_IN_PORT, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { bundler: resolveBundler(`http://127.0.0.1:${STAND_IN_PORT}`), held, posts, requests, answers };
}

test('publishes the homepage in order and reuses both verified items on the next run', async (t) => {
  const { bundler, held, posts, requests, answers } = await standInBundler(t);
  const options = { homepage: true, bundler, jwk: wallet, concurrency: 4, fundsWaitMs: 20, requestIntervalMs: 10 };
  // The plan was refused. The Lua was accepted despite the 402.
  answers.POST.push({ status: 402, refuse: true }, undefined, { status: 402 });
  const report = await publishArweaveManifest({ ...options, confirmUpload: true });
  const { plan, script } = report.homepage;
  assert.equal(formatReport(report), `HOMEPAGE_SCRIPT_ID=${script}\nHOMEPAGE_PLAN_ID=${plan}\n`);
  assert.deepEqual(
    posts.map(({ id }) => id),
    [plan, plan, script]
  );
  assert.deepEqual(
    requests.filter(({ method }) => method === 'GET').map(({ url }) => url),
    [`/${plan}`, `/${script}`]
  );
  assert.deepEqual(held.get(plan).tags, [
    { name: 'Content-Type', value: 'application/json' },
    { name: 'schema', value: 'odysee-homepage-plan@1.0' },
    { name: 'type', value: 'homepage-plan' },
  ]);
  assert.ok(held.get(script).tags.some((tag) => tag.name === 'plan' && tag.value === plan));

  requests.length = 0;
  const next = await publishArweaveManifest({ ...options, confirmUpload: true });
  assert.deepEqual(next.homepage, report.homepage);
  assert.equal(next.reusedCount, 2);
  assert.equal(next.itemBytes, 0);
  assert.deepEqual(
    requests.map(({ url }) => url),
    ['/graphql', `/${plan}`, `/${script}`]
  );
  assert.equal(posts.length, 3);
});

test('a homepage dry run checks bytes and execution tags before keeping either ID', async (t) => {
  const { bundler, held, posts } = await standInBundler(t);
  const options = { homepage: true, bundler, jwk: wallet, ...quick };
  const {
    homepage: { plan, script },
  } = await publishArweaveManifest({ ...options, confirmUpload: true });
  const program = held.get(script);
  const pool = program.tags.find((tag) => tag.name === 'category-pool-size');
  pool.value = '13';
  const changed = await publishArweaveManifest({ ...options, dryRun: true });
  assert.equal(changed.reusedCount, 1);
  assert.equal(changed.homepage.plan, plan);
  assert.notEqual(changed.homepage.script, script);

  pool.value = '12';
  held.get(plan).data[0] ^= 1;
  const replaced = await publishArweaveManifest({ ...options, dryRun: true });
  assert.equal(replaced.reusedCount, 0);
  assert.notEqual(replaced.homepage.plan, plan);
  assert.notEqual(replaced.homepage.script, script);
  assert.equal(posts.length, 2);

  const { homepage } = await publishArweaveManifest({ ...options, confirmUpload: true });
  assert.deepEqual(
    posts.slice(2).map(({ id }) => id),
    [homepage.plan, homepage.script]
  );
  assert.ok(held.get(homepage.script).tags.some((tag) => tag.name === 'plan' && tag.value === homepage.plan));
});

test('a run that stops part-way is picked up by the next, with nothing posted twice', async (t) => {
  const directory = await temporaryBuild(t);
  const standIn = await standInBundler(t);
  const waits = [];
  const options = {
    directory,
    jwk: wallet,
    bundler: standIn.bundler,
    confirmUpload: true,
    requestIntervalMs: 20,
    fundsWaitMs: 300,
    onWait: (wait) => waits.push(wait.ms),
  };

  // big.png is taken and its connection dropped. index.html is refused by the
  // rate limit, then taken. assets/app.js is taken and answered 402.
  // app-strings.json is answered 402 and not taken, for as long as the run
  // may wait.
  standIn.answers.POST.push(
    { drop: true },
    { status: 429, retryAfter: '1' },
    undefined,
    { status: 402 },
    { status: 402, refuse: true },
    { status: 402, refuse: true }
  );
  const stopped = await publishArweaveManifest({ ...options, maxWaitMs: 2100 }).then(
    () => assert.fail('the first run must stop'),
    (error) => error.message
  );

  assert.deepEqual(waits, [500, 1000, 300, 300]);
  assert.match(stopped, /tx returned 402\. Waiting 0\.3 s more would pass the 2\.1 s a run waits in all\n/);
  assert.match(stopped, /Stopped before the path manifest, with these 3 of 4 files uploaded\./);
  const firstRun = new Map();
  for (const file of ['big.png', 'index.html', 'assets/app.js']) {
    const data = await fs.readFile(path.join(directory, file));
    const item = [...standIn.held.values()].find((candidate) => candidate.data.equals(data));
    assert(stopped.includes(`\n  ${item.id}  ${file}`));
    firstRun.set(file, item.id);
  }
  assert.equal(standIn.held.size, 3);
  // The refused item went twice, the same signed item; no item went again
  // once the bundler had it.
  assert.equal(standIn.posts.length, 5);
  assert.equal(standIn.posts[3].id, standIn.posts[4].id);
  assert(standIn.posts.every((post) => !post.held));
  // The request refused with Retry-After: 1 came again a second later.
  const refused = standIn.requests.findIndex((request) => request.status === 429);
  assert.equal(standIn.requests[refused + 1].url, '/~bundler@1.0/tx');
  assert(standIn.requests[refused + 1].at - standIn.requests[refused].at >= 995);

  // The next run reads the three items back, the first read refused until a
  // date, and uploads the fourth file and the manifest. The fourth file's
  // connection is dropped before the bundler takes it.
  standIn.answers.GET.push({ status: 429, retryAfter: new Date(Date.now() + 2000).toUTCString() });
  standIn.answers.POST.push({ drop: true, refuse: true });
  standIn.posts.length = 0;
  waits.length = 0;
  const plans = [];
  const report = await publishArweaveManifest({ ...options, onPlan: (plan) => plans.push(formatPlan(plan)) });

  assert.equal(report.reusedCount, 3);
  assert.match(plans[0], /Unchanged: 3 files keep an item/);
  assert.match(plans[0], /To upload: 1 files and the path manifest/);
  for (const [file, id] of firstRun) assert.equal(report.manifest.paths[file].id, id);
  assert.equal(waits.length, 2);
  assert(waits[0] > 0 && waits[0] <= 2000);
  assert.equal(waits[1], 500);
  assert.equal(standIn.posts.length, 3);
  assert.equal(standIn.posts[0].id, standIn.posts[1].id);
  assert.equal(standIn.posts[2].id, report.id);
  assert(standIn.posts.every((post) => !post.held));
  assert.equal(standIn.held.size, 5);

  // The stand-in serves every path of the manifest with the build's bytes.
  for (const [file, { id }] of Object.entries(report.manifest.paths)) {
    const served = Buffer.from(await (await fetch(`${standIn.bundler.name}/${id}`)).arrayBuffer());
    assert(served.equals(await fs.readFile(path.join(directory, file))));
  }
});

test('posts to a HyperBEAM bundler when given a node origin', async (t) => {
  const directory = await temporaryBuild(t);
  const urls = new Set();
  // A node that keeps no index answers 404 for it: every file is uploaded.
  const fetchImpl = async (url, options = {}) => {
    urls.add(url);
    if (url === 'http://node.test/graphql') return new Response('Not Found', { status: 404 });
    assert.equal(new Headers(options.headers).get('content-type'), 'application/ans104');
    return Response.json({ id: verifyDataItem(Buffer.from(options.body)).id });
  };

  const report = await publishArweaveManifest({
    directory,
    jwk: wallet,
    bundler: resolveBundler('http://node.test/'),
    confirmUpload: true,
    fetchImpl,
    ...quick,
  });
  assert.deepEqual([...urls], ['http://node.test/graphql', 'http://node.test/~bundler@1.0/tx']);
  assert.equal(report.reusedCount, 0);
});

test('refuses to upload without a wallet, a confirmation, or the bundler echoing the item ID', async (t) => {
  const directory = await temporaryBuild(t);
  const fetchImpl = async () => assert.fail('nothing may be requested');

  await assert.rejects(publishArweaveManifest({ directory, jwk: wallet, fetchImpl }), /--dry-run or --confirm-upload/);
  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, dryRun: true, confirmUpload: true, fetchImpl }),
    /--dry-run or --confirm-upload/
  );
  await assert.rejects(publishArweaveManifest({ directory, confirmUpload: true, fetchImpl }), /--wallet/);
  await assert.rejects(
    publishArweaveManifest({
      directory,
      jwk: wallet,
      confirmUpload: true,
      fetchImpl: async (url) => (url.endsWith('/graphql') ? indexPage() : Response.json({ id: 'not-the-item-id' })),
      ...quick,
    }),
    /expected/
  );
  assert.throws(() => resolveBundler('irys'), /Unknown bundler/);
});
