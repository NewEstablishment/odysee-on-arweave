import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  MANIFEST_CONTENT_TYPE,
  MANIFEST_ID_REGEX,
  contentTypeForPath,
  createPathManifest,
  publishStaticManifest,
  validateStaticBuild,
} from './static-manifest.mjs';

function wallet() {
  return new Response('{}', {
    headers: [
      ['set-cookie', 'secret-test=a; HttpOnly'],
      ['set-cookie', 'wallet-test=b; HttpOnly'],
    ],
  });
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

test('publishes assets and the manifest through generic signed writes', async (t) => {
  const directory = await temporaryBuild(t);
  const expectedIndex = await fs.readFile(path.join(directory, 'index.html'));
  const requests = [];
  const manifestId = testId(200);
  let assetNumber = 0;

  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/~secret@1.0/generate?persist=client')) return wallet();
    const target = new URL(url);
    if (!options.method || options.method === 'GET') {
      assert.equal(target.pathname, `/${manifestId}`);
      return new Response(expectedIndex, { headers: { 'content-type': 'text/html' } });
    }

    const headers = new Headers(options.headers);
    assert.equal(headers.get('cookie'), 'secret-test=a; wallet-test=b');
    const file = options.body.get('payload');
    const body = Buffer.from(await file.arrayBuffer());
    const record = { type: file.type, body, url: `${target.pathname}${target.search}` };
    requests.push(record);
    assert.equal(options.method, 'POST');
    assert.equal(
      record.url,
      '/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store/id&committers=all'
    );
    assert.equal(headers.get('x-odysee-auth-token'), 'test-token');

    if (file.type === MANIFEST_CONTENT_TYPE) {
      return Response.json({ body: manifestId });
    }

    assetNumber += 1;
    const id = testId(assetNumber);
    return Response.json({ body: id });
  };

  const progress = [];
  const result = await publishStaticManifest({
    directory,
    nodeUrl: 'http://manifest.test',
    authToken: 'test-token',
    concurrency: 2,
    fetchImpl,
    onProgress: (entry) => progress.push(entry),
  });

  assert.equal(result.id, manifestId);
  assert.equal(result.fileCount, 3);
  assert.equal(progress.length, 3);
  assert(Object.values(result.manifest.paths).every(({ id }) => MANIFEST_ID_REGEX.test(id)));

  const manifestRequest = requests.find((record) => record.type === MANIFEST_CONTENT_TYPE);
  assert(manifestRequest);
  const manifest = JSON.parse(manifestRequest.body.toString('utf8'));
  assert.deepEqual(Object.keys(manifest.paths), ['assets/app.js', 'img/pixel.png', 'index.html']);
});

test('retries transient write failures without losing manifest progress', async (t) => {
  const directory = await temporaryBuild(t);
  const expectedIndex = await fs.readFile(path.join(directory, 'index.html'));
  const manifestId = testId(220);
  let attempts = 0;
  let successfulWrites = 0;

  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/~secret@1.0/generate?persist=client')) return wallet();
    if (!options.method || options.method === 'GET') {
      return new Response(expectedIndex, { headers: { 'content-type': 'text/html' } });
    }

    attempts += 1;
    if (attempts === 1) throw new TypeError('fetch failed');
    if (attempts === 2) return new Response('busy', { status: 503 });

    if (options.body.get('payload').type === MANIFEST_CONTENT_TYPE) {
      return Response.json({ body: manifestId });
    }
    successfulWrites += 1;
    return Response.json({ body: testId(successfulWrites) });
  };

  const result = await publishStaticManifest({
    directory,
    nodeUrl: 'http://manifest.test',
    concurrency: 1,
    fetchImpl,
  });

  assert.equal(result.id, manifestId);
  assert.equal(result.fileCount, 3);
  assert.equal(attempts, 6);
});
