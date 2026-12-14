import assert from 'node:assert/strict';
import test from 'node:test';
import { DataItem } from 'warp-arbundles';
import { generateWallet, signDataItem } from '../../build/arweave-manifest.mjs';
import { SIGN_ITEM_PATH } from '../../ui/util/nativeWrite.mjs';
import { walletSigner } from '../../ui/util/walletSigner.ts';

const key = generateWallet();
const info = '/~meta@1.0/info/bundler-ans104';
const tx =
  '/~relay@1.0/call?relay-path=https%3A%2F%2Fbundler.test%2F~bundler%401.0%2Ftx&relay-method=POST&content-type=application%2Fans104';
const store = '/~ans104@1.0/deserialize&cache-control=no-cache,store';
const video = store + '/id&committers=all';
const commitment = { 'commitment-device': 'ans104@1.0' };
let node = 0;

function setup(t, { origin = 'https://bundler.test:443', receipt, storeReplies = [], offline } = {}) {
  const base = 'http://node' + ++node + '.test';
  const requests = [];
  const signed = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = url.startsWith(base + '/') ? url.slice(base.length) : url;
    requests.push({ path, ...options });
    if (path === offline) throw new TypeError('Failed to fetch');
    if (path === info) return origin === null ? new Response(null, { status: 404 }) : new Response(origin);
    if (path === SIGN_ITEM_PATH) {
      const { body = '', ...fields } = JSON.parse(options.body).payload;
      const tags = Object.entries(fields).map(([name, value]) => ({ name, value }));
      const item = await signDataItem(key, Buffer.from(body), 'application/json', tags);
      signed.push(item);
      return new Response(item.raw);
    }
    const id = await new DataItem(Buffer.from(options.body)).id;
    if (path === tx) return receipt?.clone() || new Response(null, { headers: { id } });
    if (path === video) return Response.json({ body: id });
    if (path === store) {
      const reply = storeReplies.shift();
      return reply ? reply(id) : Response.json({ commitments: { [id]: commitment } });
    }
    throw new Error('Unexpected request to ' + url);
  });
  const write = () => walletSigner(base).write({ body: 'hello' }, 'comment');
  return { base, write, signed, requests, paths: () => requests.map((r) => r.path) };
}

test('discover once across signers and submit identical signed bytes to the bundler before storage', async (t) => {
  const { write, signed, requests, paths } = setup(t);
  const ids = await Promise.all([write(), write()]);
  assert.deepEqual(ids.sort(), signed.map((item) => item.id).sort());
  assert.equal(requests.length, 7);
  assert.deepEqual(paths().slice(0, 3), [info, SIGN_ITEM_PATH, SIGN_ITEM_PATH]);
  for (const body of new Set(requests.slice(3).map((r) => r.body))) {
    assert.deepEqual(
      requests.filter((r) => r.body === body).map((r) => r.path),
      [tx, store]
    );
  }
  for (const request of requests.slice(3)) {
    assert.equal(request.method, 'POST');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.accept, request.path === tx ? '*/*' : 'application/json');
    assert.equal(request.headers['content-type'], 'application/octet-stream');
    assert.ok(signed.some(({ raw }) => raw.equals(request.body)));
  }
});

test('a failed discovery is retried on the next write and a valid answer is reused', async (t) => {
  const { write, paths, signed } = setup(t);
  fetch.mock.mockImplementationOnce(async () => {
    throw new TypeError('Connection dropped');
  });
  await assert.rejects(write(), /bundler/);
  assert.equal(await write(), signed[0].id);
  assert.equal(await write(), signed[1].id);
  assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx, store, SIGN_ITEM_PATH, tx, store]);
});

test('Gateway upload lists and maps are self-contained tags for the charging bundler', async (t) => {
  const { base, requests } = setup(t);
  const id = await walletSigner(base).write(
    { tags: ['one', 'two'], languages: ['en'], video: { width: 640 } },
    'upload'
  );
  const expected = {
    tags: '["one","two"]',
    languages: '["en"]',
    video: '{"width":640}',
  };
  assert.deepEqual(JSON.parse(requests[1].body).payload, expected);
  const item = new DataItem(Buffer.from(requests.find((r) => r.path === tx).body));
  assert.equal(await item.id, id);
  assert.ok(await item.isValid());
  assert.deepEqual(Object.fromEntries(item.tags.map(({ name, value }) => [name, value])), {
    'Content-Type': 'application/json',
    ...expected,
  });
});

test('a different bundler ID prevents storage', async (t) => {
  const { write, paths } = setup(t, { receipt: new Response(null, { headers: { id: 'other' } }) });
  await assert.rejects(write(), /different data item ID/);
  assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx]);
});

for (const offline of [SIGN_ITEM_PATH, tx]) {
  test('a lost node connection stops at ' + offline, async (t) => {
    const { write, paths } = setup(t, { offline });
    await assert.rejects(write(), { message: 'Could not reach the node. Check your connection and try again.' });
    assert.deepEqual(paths(), offline === tx ? [info, SIGN_ITEM_PATH, tx] : [info, SIGN_ITEM_PATH]);
  });
}

for (const [body, message] of [
  ['blocked_host', 'This node blocks its configured bundler. Contact the node operator.'],
  ['', 'The node could not confirm delivery to the bundler. Try again later.'],
]) {
  test(message, async (t) => {
    const receipt = new Response(body, { status: 400, headers: { 'ao-result': 'body' } });
    const { write, paths } = setup(t, { receipt });
    await assert.rejects(write(), { message });
    assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx]);
  });
}

for (const [status, message] of [
  [402, 'The free upload allowance is used up.'],
  [400, 'Could not save the comment (400). Try again.'],
]) {
  test('a ' + status + ' never retries, signs again or writes the node', async (t) => {
    const { write, paths } = setup(t, { receipt: new Response(null, { status }) });
    await assert.rejects(write(), { message });
    assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx]);
  });
}

test('only the store request retries after acceptance', async (t) => {
  const { write, signed, requests, paths } = setup(t, {
    storeReplies: [() => Promise.reject(new TypeError()), () => new Response(null, { status: 503 })],
  });
  assert.equal(await write(), signed[0].id);
  assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx, store, store, store]);
  for (const request of requests.slice(2)) assert.ok(signed[0].raw.equals(request.body));
});

test('a reference receipt names its own commitment even when id resolves to its value', async (t) => {
  const snapshot = 's'.repeat(43);
  const reference = (id) =>
    Response.json({
      device: 'reference@1.0',
      'reference-value': snapshot,
      id: snapshot,
      commitments: { transport: { 'commitment-device': 'httpsig@1.0' }, [id]: commitment },
    });
  const { write, signed, paths } = setup(t, { storeReplies: [reference] });
  assert.equal(await write(), signed[0].id);
  assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx, store]);
});

test('only the exact ANS-104 commitment counts as storage', async (t) => {
  const storeReplies = [
    (id) => Response.json({ id, body: id }),
    () => Response.json({ commitments: { other: commitment } }),
    (id) => Response.json({ commitments: { [id]: { 'commitment-device': 'httpsig@1.0' } } }),
  ];
  const { write, paths } = setup(t, { storeReplies });
  await assert.rejects(write(), /accepted.*node.*[Dd]o not submit/);
  assert.deepEqual(paths(), [info, SIGN_ITEM_PATH, tx, store, store, store]);
});

test('a missing or invalid origin stops before signing or posting', async (t) => {
  for (const origin of [
    null,
    '',
    'bad',
    'ftp://host',
    'https://a@b',
    'http://host:65536',
    'http://host/x',
    'http://host/',
    'http://host/..',
    'http://host?',
    'http://host#',
    'http:host',
    'http://host\\x',
  ]) {
    const { write, paths } = setup(t, { origin });
    await assert.rejects(write(), /bundler/);
    assert.deepEqual(paths(), [info]);
  }
});

test('one-time video items go straight to storage without even discovering a bundler', async (t) => {
  const { base, paths } = setup(t);
  const signer = walletSigner(base);
  const piece = new Blob(['video'], { type: 'video/mp4' });
  const pieceId = await signer.write(piece, 'segment', { 'channel-id': 'c'.repeat(43), 'hls-key': '1' });
  assert.match(pieceId, /^[\w-]{43}$/);
  assert.deepEqual(paths(), [video]);
});
