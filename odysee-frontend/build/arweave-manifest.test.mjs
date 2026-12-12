import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  arweaveContentTypeForPath,
  formatReport,
  generateWallet,
  publishArweaveManifest,
  resolveBundler,
  signDataItem,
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

function turboReads(url) {
  if (url === 'https://upload.ardrive.io/') {
    return Response.json({ freeUploadLimitBytes: 107520, freeTier: { lifetimeBytes: 10485760, maxItemBytes: 107520 } });
  }
  if (url === 'https://payment.ardrive.io/v1/rates') {
    return Response.json({ winc: '1000000', fiat: { usd: 2 }, perDataItemFeeWinc: '7' });
  }
  if (url.startsWith('https://payment.ardrive.io/v1/balance?address=')) {
    return Response.json({ winc: '1000000000', effectiveBalance: '1000000000' });
  }
  const priced = url.match(/^https:\/\/payment\.ardrive\.io\/v1\/price\/bytes\/([0-9]+)$/);
  assert(priced, `unexpected request: ${url}`);
  return Response.json({ winc: String(Number(priced[1]) * 10) });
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

test('a dry run signs and quotes but never writes', async (t) => {
  const directory = await temporaryBuild(t);
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push(url);
    assert(!options.method || options.method === 'GET', 'a dry run must not write');
    return turboReads(url);
  };

  const report = await publishArweaveManifest({ directory, dryRun: true, thresholdBytes: 2048, fetchImpl });

  assert.equal(report.ephemeralSigner, true);
  assert.equal(report.fileCount, 4);
  assert.equal(report.itemCount, 5);
  assert.equal(report.excludedCount, 6);
  assert.deepEqual(Object.keys(report.manifest.paths), ['app-strings.json', 'assets/app.js', 'big.png', 'index.html']);
  assert.equal(report.overThresholdCount, 1);
  assert.equal(report.largest[0].path, 'big.png');
  assert.equal(report.quote.prices.total.winc, String(report.itemBytes * 10 + 7 * 4));
  assert.equal(report.quote.prices.overThreshold.bytes, report.largest[0].itemBytes);
  assert.equal(report.quote.prices.overThreshold.winc, String(report.largest[0].itemBytes * 10));
  assert.equal(report.quote.prices.total.usd, (report.itemBytes * 10 + 7 * 4) * 2e-6);
  assert(requests.includes(`https://payment.ardrive.io/v1/price/bytes/${report.itemBytes}`));

  const text = formatReport(report);
  assert.match(text, /^DRY RUN: nothing was uploaded\./);
  assert.match(text, /Items: 5 \(4 files \+ the path manifest; 6 files excluded\)/);
  assert.match(text, /"maxItemBytes":107520/);
});

test('uploads every item, then the manifest, to the bundler', async (t) => {
  const directory = await temporaryBuild(t);
  const posted = [];
  let failures = 1;
  const fetchImpl = async (url, options = {}) => {
    if (options.method !== 'POST') return turboReads(url);
    assert.equal(url, 'https://upload.ardrive.io/v1/tx');
    assert.equal(new Headers(options.headers).get('content-type'), 'application/octet-stream');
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
  assert.match(formatReport(report), new RegExp(`Manifest URL: https://arweave.net/${report.id}/`));
});

test('uploads nothing when the signer cannot pay, and the largest item first when it can', async (t) => {
  const directory = await temporaryBuild(t);
  const posted = [];
  const fetchFor =
    (balance) =>
    async (url, options = {}) => {
      if (options.method === 'POST') {
        const checked = verifyDataItem(Buffer.from(options.body));
        posted.push(checked);
        return Response.json({ id: checked.id });
      }
      if (url.startsWith('https://payment.ardrive.io/v1/balance?address=')) {
        assert.equal(url, `https://payment.ardrive.io/v1/balance?address=${walletAddress(wallet)}`);
        return balance === null ? new Response('User Not Found', { status: 404 }) : Response.json({ winc: balance });
      }
      return turboReads(url);
    };

  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor(null) }),
    /holds 0 winc at turbo; this upload can cost [0-9]+ winc .*Nothing was uploaded/
  );
  await assert.rejects(
    publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor('100') }),
    /holds 100 winc/
  );
  assert.equal(posted.length, 0);

  await publishArweaveManifest({ directory, jwk: wallet, confirmUpload: true, fetchImpl: fetchFor('1000000000') });
  assert.equal(posted.length, 5);
  assert.equal(posted[0].data.length, 2048);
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
      fetchImpl: async (url, options = {}) =>
        options.method === 'POST' ? Response.json({ id: 'not-the-item-id' }) : turboReads(url),
    }),
    /expected/
  );
  assert.throws(() => resolveBundler('irys'), /Unknown bundler/);
});
