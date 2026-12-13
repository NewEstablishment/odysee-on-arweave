import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  arweaveContentTypeForPath,
  bundlerBalance,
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
  let failures = 1;
  const fetchImpl = async (url, options = {}) => {
    assert.equal(url, 'https://up.arweave.net/~bundler@1.0/tx');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('content-type'), 'application/ans104');
    if (failures) {
      failures -= 1;
      return new Response('busy', { status: 503 });
    }
    const checked = verifyDataItem(Buffer.from(options.body));
    assert.equal(checked.verified, true);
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
  });

  assert.equal(posted.length, 5);
  assert.equal(progress.length, 4);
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
      const checked = verifyDataItem(Buffer.from(options.body));
      posted.push(checked);
      return refuse ? new Response('too large', { status: 413 }) : Response.json({ id: checked.id });
    };

  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor(true) }),
    /Bundler returned 413 for big\.png/
  );
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.length, 2048);

  await publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor(false) });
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

test('reuses only a mined item of the signer with the same type and bytes', async (t) => {
  const directory = await temporaryBuild(t);
  const big = await fs.readFile(path.join(directory, 'big.png'));
  const other = Buffer.alloc(big.length, 1);
  const id = (character) => character.repeat(43);
  const node = (itemId, size, type, height) => ({
    cursor: itemId,
    node: {
      id: itemId,
      data: { size: String(size) },
      block: height ? { height } : null,
      tags: [{ name: 'Content-Type', value: type }],
    },
  });
  const pages = [
    [node(id('a'), big.length, 'image/png', null), node(id('b'), big.length, 'text/css', 7)],
    [node(id('c'), big.length, 'image/png', 7), node(id('d'), big.length, 'image/png', 7)],
  ];
  const stored = { [id('a')]: big, [id('b')]: big, [id('c')]: other, [id('d')]: big };
  const queries = [];
  const read = [];
  const posted = [];
  const fetchImpl = async (url, options = {}) => {
    if (url === 'https://up.arweave.net/graphql') {
      queries.push(JSON.parse(options.body).query);
      return Response.json({
        data: { transactions: { pageInfo: { hasNextPage: queries.length === 1 }, edges: pages[queries.length - 1] } },
      });
    }
    if (options.method !== 'POST') {
      read.push(url);
      return new Response(stored[url.slice('https://up.arweave.net/'.length)]);
    }
    const checked = verifyDataItem(Buffer.from(options.body));
    posted.push(checked);
    return Response.json({ id: checked.id });
  };

  const report = await publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, reuse: true, fetchImpl });

  assert.match(queries[0], new RegExp(`owners: \\["${walletAddress(wallet)}"\\], first: 100\\)`));
  assert.match(queries[1], new RegExp(`after: "${id('b')}"`));
  assert.deepEqual(read, [`https://up.arweave.net/${id('c')}`, `https://up.arweave.net/${id('d')}`]);
  assert.equal(report.manifest.paths['big.png'].id, id('d'));
  assert.equal(report.reusedCount, 1);
  assert.equal(posted.length, 4);
  assert(posted.every((item) => item.data.length !== big.length));
  assert.match(formatReport(report), /Reused: 1 files keep items the signer already has on Arweave/);

  await assert.rejects(
    publishArweaveManifest({ directory, dryRun: true, reuse: true, fetchImpl }),
    /--reuse needs --wallet/
  );
});

test('does not retry an upload the allowance cannot cover', async (t) => {
  const directory = await temporaryBuild(t);
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return new Response('Insufficient funds.', { status: 402 });
  };

  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl }),
    /Bundler returned 402 for big\.png/
  );
  assert.equal(requests, 1);
});

test('posts to a HyperBEAM bundler when given a node origin', async (t) => {
  const directory = await temporaryBuild(t);
  const urls = new Set();
  const fetchImpl = async (url, options = {}) => {
    urls.add(url);
    assert.equal(new Headers(options.headers).get('content-type'), 'application/ans104');
    return Response.json({ id: verifyDataItem(Buffer.from(options.body)).id });
  };

  await publishArweaveManifest({
    directory,
    jwk: wallet,
    bundler: resolveBundler('http://node.test/'),
    confirmUpload: true,
    fetchImpl,
  });
  assert.deepEqual([...urls], ['http://node.test/~bundler@1.0/tx']);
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
      fetchImpl: async () => Response.json({ id: 'not-the-item-id' }),
    }),
    /expected/
  );
  assert.throws(() => resolveBundler('irys'), /Unknown bundler/);
});
