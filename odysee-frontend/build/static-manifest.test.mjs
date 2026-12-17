import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArweaveSigner, DataItem } from 'warp-arbundles';

import { STORE_ITEM_PATH } from '../ui/util/nativeWrite.mjs';
import { generateWallet, walletAddress } from './arweave-manifest.mjs';
import {
  MANIFEST_CONTENT_TYPE,
  MANIFEST_ID_REGEX,
  contentTypeForPath,
  createPathManifest,
  publishStaticManifest,
  validateStaticBuild,
} from './static-manifest.mjs';

const jwk = generateWallet();

// The node's answer to a store: the item's commitment, once its signature
// verifies.
async function stored(options) {
  const item = new DataItem(Buffer.from(options.body));
  assert.equal(new Headers(options.headers).get('content-type'), 'application/octet-stream');
  assert(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature));
  assert.equal(
    Buffer.from(await crypto.subtle.digest('SHA-256', item.rawOwner)).toString('base64url'),
    walletAddress(jwk)
  );
  const id = await item.id;
  return { item, id, response: Response.json({ commitments: { [id]: { 'commitment-device': 'ans104@1.0' } } }) };
}

function testId(index) {
  return Buffer.alloc(32, index).toString('base64url');
}

async function temporaryBuild(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odysee-static-manifest-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, 'assets'), { recursive: true });
  await fs.mkdir(path.join(directory, 'img'), { recursive: true });
  await fs.writeFile(path.join(directory, 'index.html'), '<!doctype html><title>Odysee</title>');
  await fs.writeFile(path.join(directory, 'assets', 'app.js'), 'console.log("odysee")');
  await fs.writeFile(path.join(directory, 'img', 'pixel.png'), Buffer.from([1, 2, 3]));
  return directory;
}

test('creates a deterministic Arweave path manifest', () => {
  const manifest = createPathManifest(
    new Map([
      ['index.html', testId(1)],
      ['assets/app.js', testId(2)],
    ])
  );

  assert.deepEqual(Object.keys(manifest.paths), ['assets/app.js', 'index.html']);
  assert.deepEqual(manifest.index, { path: 'index.html' });
  assert.equal(manifest.manifest, 'arweave/paths');
  assert.equal(manifest.version, '0.1.0');
  assert.equal(contentTypeForPath('font/app.woff2'), 'font/woff2');
});

test('rejects paths reserved by HyperBEAM', async (t) => {
  const directory = await temporaryBuild(t);
  await fs.writeFile(path.join(directory, 'assets', 'vendor~ui.js'), 'bad');
  await assert.rejects(validateStaticBuild(directory), /Unsafe manifest path/);
});

test('rejects a path segment that HyperBEAM reads as a private key', async (t) => {
  const directory = await temporaryBuild(t);
  await fs.writeFile(path.join(directory, 'assets', 'Privacypolicy-BrheJPIN.js'), 'bad');
  await assert.rejects(validateStaticBuild(directory), /Unsafe manifest path: assets\/Privacypolicy-BrheJPIN\.js/);
});

test('publishes assets and the manifest as items the key signs', async (t) => {
  const directory = await temporaryBuild(t);
  const expectedIndex = await fs.readFile(path.join(directory, 'index.html'));
  const items = [];
  let manifestId;

  const fetchImpl = async (url, options = {}) => {
    const target = new URL(url);
    if (!options.method || options.method === 'GET') {
      assert.equal(target.pathname, `/${manifestId}`);
      return new Response(expectedIndex, { headers: { 'content-type': 'text/html' } });
    }
    assert.equal(options.method, 'POST');
    assert.equal(`${target.pathname}${target.search}`, STORE_ITEM_PATH);
    const { item, id, response } = await stored(options);
    items.push(item);
    if (item.tags[0].value === MANIFEST_CONTENT_TYPE) manifestId = id;
    return response;
  };

  const progress = [];
  const result = await publishStaticManifest({
    directory,
    nodeUrl: 'http://manifest.test',
    jwk,
    concurrency: 2,
    fetchImpl,
    onProgress: (entry) => progress.push(entry),
  });

  assert.equal(result.id, manifestId);
  assert.equal(result.fileCount, 3);
  assert.equal(progress.length, 3);
  assert(Object.values(result.manifest.paths).every(({ id }) => MANIFEST_ID_REGEX.test(id)));
  const manifestItem = items.find((item) => item.tags[0].value === MANIFEST_CONTENT_TYPE);
  const manifest = JSON.parse(manifestItem.rawData.toString('utf8'));
  assert.deepEqual(Object.keys(manifest.paths), ['assets/app.js', 'img/pixel.png', 'index.html']);
  const png = items.find((item) => item.tags[0].value === 'image/png');
  assert.equal(manifest.paths['img/pixel.png'].id, await png.id);
  assert.deepEqual([...png.rawData], [1, 2, 3]);
});

test('retries transient write failures without losing manifest progress', async (t) => {
  const directory = await temporaryBuild(t);
  const expectedIndex = await fs.readFile(path.join(directory, 'index.html'));
  let attempts = 0;
  let manifestId;

  const fetchImpl = async (url, options = {}) => {
    if (!options.method || options.method === 'GET') {
      return new Response(expectedIndex, { headers: { 'content-type': 'text/html' } });
    }

    attempts += 1;
    if (attempts === 1) throw new TypeError('fetch failed');
    if (attempts === 2) return new Response('busy', { status: 503 });
    const { item, id, response } = await stored(options);
    if (item.tags[0].value === MANIFEST_CONTENT_TYPE) manifestId = id;
    return response;
  };

  const result = await publishStaticManifest({
    directory,
    nodeUrl: 'http://manifest.test',
    jwk,
    concurrency: 1,
    fetchImpl,
  });

  assert.equal(result.id, manifestId);
  assert.equal(result.fileCount, 3);
  assert.equal(attempts, 6);
});

test('refuses a store the node did not confirm', async (t) => {
  const directory = await temporaryBuild(t);
  const fetchImpl = async () => Response.json({ body: testId(1) });
  await assert.rejects(
    publishStaticManifest({ directory, nodeUrl: 'http://manifest.test', jwk, fetchImpl }),
    /did not store the signed item/
  );
});
