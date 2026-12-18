// The page's write path against a real node (`HYPERBEAM_BASE_URL`), with
// wallets over real keys of both account types: the wallet signs, the page
// checks the item, stores it with one POST, then dispatches the action's
// items as one ANS-104 bundle. Dispatch reaches only the test wallet's sink.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { DataItem } from 'warp-arbundles';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { STORE_ITEM_PATH, STORE_VIDEO_PATH } from '../../ui/util/nativeWrite.mjs';
import { ans104Bundle, walletSigner } from '../../ui/util/walletSigner.ts';
import { referenceSetMessage, nextReferenceTimestamp } from '../../ui/util/nativeReferences.ts';
import { decryptWeavemailEnvelope, eciesWrap, encryptWeavemailEnvelope } from '../../ui/util/weavemail.ts';
import { act, owner, referenceHead, referenceMessage, storePieces, verified, writeChannel } from './stock-writes.mjs';
import { browserWallet, eciesUnwrap, readBundle, testWallet } from './test-wallet.mjs';

const node = String(process.env.HYPERBEAM_BASE_URL || '').replace(/\/+$/, '');
assert.match(node, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'Set HYPERBEAM_BASE_URL to a local test node');
const VECTOR =
  process.env.ECIES_VECTOR || '/private/tmp/claude-501/s/983709485822/scratchpad/ecies-secp256k1-vector.json';

async function raw(id) {
  const response = await fetch(`${node}/${id}`, { headers: { accept: 'application/ans104' } });
  assert.equal(response.status, 200);
  return Buffer.from(await response.arrayBuffer());
}

for (const kind of ['rsa', 'secp256k1']) {
  test(`${kind}: an action's items are stored, read back as the account's, and dispatched as one bundle`, async () => {
    const wallet = testWallet(kind);
    const channel = await writeChannel(node, `write-${kind}-${Date.now()}`, wallet);
    for (const id of [channel.item, channel.id]) {
      assert.equal(await verified(node, id), true);
      assert.equal(await owner(node, id), wallet.address);
    }
    assert.equal(wallet.dispatched.length, 1);
    const [bundle] = wallet.dispatched;
    assert.deepEqual(await Promise.all(bundle.map((item) => item.id)), [channel.item, channel.id]);
    for (const item of bundle) assert.deepEqual(await raw(await item.id), item.getRaw());

    // A set by the same account moves the head: the node's query finds the
    // signer by the name it gives it (a `did:pkh` for type 3).
    const init = await referenceMessage(node, channel.id);
    assert.equal(init.owner, wallet.address);
    if (kind === 'secp256k1') assert.match(init.committer, /^uri-did-pkh-eip155-1-0x[0-9a-f]{40}$/);
    const set = await act(node, wallet, (write) =>
      write(referenceSetMessage(channel.id, channel.item, nextReferenceTimestamp(init)), 'set')
    );
    assert.equal((await referenceHead(node, init)).id, set);
  });
}

test('the bundle carries the signed bytes and IDs, and parses back', async () => {
  const wallet = testWallet('secp256k1');
  const items = await Promise.all(
    ['a', 'b'].map(async (data) => {
      const bytes = Buffer.from(
        await wallet.provider.signDataItem({ data: Buffer.from(data), tags: [{ name: 'x', value: data }] })
      );
      const item = new DataItem(bytes);
      return { id: await item.id, rawId: await item.rawId, bytes };
    })
  );
  const parsed = await readBundle(Buffer.from(ans104Bundle(items)));
  assert.deepEqual(
    await Promise.all(parsed.map((item) => item.id)),
    items.map(({ id }) => id)
  );
  assert.deepEqual(
    parsed.map((item) => item.rawData.toString()),
    ['a', 'b']
  );
});

for (const kind of ['rsa', 'secp256k1']) {
  test(`${kind}: video pieces are signed in one request by the account and kept on the node alone`, async () => {
    const wallet = testWallet(kind);
    const pieces = [1, 2, 3].map((n) => ({
      body: new Blob([Buffer.alloc(1000 * n, n)], { type: 'video/mp4' }),
      fields: { 'channel-id': 'c'.repeat(43), 'hls-key': `key-${n}-${Date.now()}` },
    }));
    const ids = await storePieces(node, wallet, pieces);
    assert.deepEqual(wallet.provider.batches, [3]);
    assert.equal(wallet.dispatched.length, 0);
    for (const [index, id] of ids.entries()) {
      assert.equal(await owner(node, id), wallet.address);
      assert.deepEqual(new DataItem(await raw(id)).rawData, Buffer.alloc(1000 * (index + 1), index + 1));
    }
  });
}

test('a video file of an action is stored and not dispatched; an image is dispatched', async () => {
  const wallet = testWallet();
  const [video, image] = await act(node, wallet, async (write) => [
    await write(new Blob([Buffer.alloc(2048, 7)], { type: 'video/webm' }), 'media'),
    await write(new Blob([Buffer.from([137, 80, 78, 71])], { type: 'image/png' }), 'thumbnail'),
  ]);
  assert.equal(await owner(node, video), wallet.address);
  assert.deepEqual(await Promise.all(wallet.dispatched[0].map((item) => item.id)), [image]);
});

// A node in front of the real one that answers transiently first.
async function flakyNode(t, statuses) {
  const seen = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    seen.push(request.url);
    const status = statuses.shift();
    if (status) return response.writeHead(status).end('busy');
    const upstream = await fetch(node + request.url, {
      method: request.method,
      headers: { accept: request.headers.accept, 'content-type': request.headers['content-type'] },
      body: request.method === 'POST' ? Buffer.concat(chunks) : undefined,
    });
    response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || '' });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

test('a store is retried only for a transient answer', async (t) => {
  const wallet = testWallet();
  const flaky = await flakyNode(t, [503, 429]);
  const id = await act(flaky.url, wallet, (write) => write({ body: 'retry', type: 'note' }, 'note'));
  assert.deepEqual(flaky.seen, [STORE_ITEM_PATH, STORE_ITEM_PATH, STORE_ITEM_PATH]);
  assert.equal(await owner(node, id), wallet.address);

  const refused = await flakyNode(t, [400]);
  await assert.rejects(
    act(refused.url, wallet, (write) => write({ body: 'refused', type: 'note' }, 'note')),
    /Could not save the note \(400\)/
  );
  assert.deepEqual(refused.seen, [STORE_ITEM_PATH]);
});

test('a failed dispatch leaves the write in place and reports it', async () => {
  const wallet = testWallet();
  wallet.provider.dispatch = async () => {
    throw new Error('bundler unreachable');
  };
  globalThis.window = { permawebConnect: wallet.provider };
  const failures = [];
  const signer = walletSigner(node, browserWallet(wallet), (ids, error) => failures.push({ ids, error }));
  const id = await signer.write((write) => write({ body: 'kept', type: 'note' }, 'note'));
  assert.equal(await owner(node, id), wallet.address);
  assert.deepEqual(
    failures.map(({ ids }) => ids),
    [[id]]
  );
  assert.match(failures[0].error.message, /bundler unreachable/);
});

test('an item the wallet changed, or another account signed, is never stored', async (t) => {
  const flaky = await flakyNode(t, []);
  const wallet = testWallet();
  const other = testWallet();
  const sign = wallet.provider.signDataItem;
  wallet.provider.signDataItem = ({ data, tags }) => sign({ data, tags: [...tags, { name: 'extra', value: '1' }] });
  await assert.rejects(
    act(flaky.url, wallet, (write) => write({ body: 'changed', type: 'note' }, 'note')),
    /different or invalid data item/
  );
  wallet.provider.signDataItem = other.provider.signDataItem;
  await assert.rejects(
    act(flaky.url, wallet, (write) => write({ body: 'other', type: 'note' }, 'note')),
    /different or invalid data item/
  );
  assert.deepEqual(flaky.seen, []);
  assert.deepEqual(STORE_VIDEO_PATH.startsWith(STORE_ITEM_PATH), true);
});

for (const [kind, flavor, wrap] of [
  ['rsa', 'permaweb', 'rsa-oaep-permawebos'],
  ['rsa', 'wander', 'rsa-oaep'],
  ['secp256k1', 'permaweb', 'ecies-secp256k1'],
]) {
  test(`private data: ${flavor} ${kind} seals to the account key and opens with the wallet's decrypt`, async () => {
    const wallet = testWallet(kind, flavor);
    globalThis.window = { [flavor === 'wander' ? 'arweaveWallet' : 'permawebConnect']: wallet.provider };
    const signer = walletSigner(node, browserWallet(wallet), () => {});
    const recipient = await signer.recipient();
    assert.equal(recipient.wrap, wrap);
    const envelope = await encryptWeavemailEnvelope('secret follows', recipient, 1024);
    assert.equal(envelope.key_wrap, wrap);
    assert.equal(await decryptWeavemailEnvelope(envelope, signer.unwrap, 1024), 'secret follows');
    // Another account's wallet cannot open it.
    const stranger = testWallet(kind, flavor);
    globalThis.window = { [flavor === 'wander' ? 'arweaveWallet' : 'permawebConnect']: stranger.provider };
    const strangerSigner = walletSigner(node, browserWallet(stranger), () => {});
    await assert.rejects(decryptWeavemailEnvelope(envelope, strangerSigner.unwrap, 1024), /failed authentication/);
    // A locked wallet that needs a click keeps its code, so the page can ask.
    const locked = async () => {
      throw Object.assign(new Error('Click to unlock'), { code: 'user-action-required' });
    };
    await assert.rejects(decryptWeavemailEnvelope(envelope, locked, 1024), { code: 'user-action-required' });
  });
}

test('a public key of another account is refused for sealing', async () => {
  const wallet = testWallet('secp256k1');
  const other = testWallet('secp256k1');
  wallet.provider.getActivePublicKey = async () => other.publicKey;
  globalThis.window = { permawebConnect: wallet.provider };
  await assert.rejects(walletSigner(node, browserWallet(wallet), () => {}).recipient(), /another account/);
});

test(
  'ECIES-secp256k1 v1 matches the PermawebOS vector',
  { skip: !existsSync(VECTOR) && `no vector at ${VECTOR}` },
  async () => {
    const vector = JSON.parse(readFileSync(VECTOR, 'utf8'));
    const hex = (value) => Buffer.from(value, 'hex');
    const wrapped = await eciesWrap(
      Buffer.from(vector.publicKeyB64url, 'base64url'),
      hex(vector.plaintextHex),
      new TextEncoder().encode(vector.label),
      hex(vector.ephemeralPrivateKeyHex),
      hex(vector.ivHex)
    );
    assert.equal(Buffer.from(wrapped).toString('base64url'), vector.ciphertextB64url);
    const opened = await eciesUnwrap(
      hex(vector.privateKeyHex),
      Buffer.from(vector.ciphertextB64url, 'base64url'),
      new TextEncoder().encode(vector.label)
    );
    assert.equal(opened.toString('hex'), vector.plaintextHex);
    assert.deepEqual(
      Buffer.from(secp256k1.getPublicKey(hex(vector.privateKeyHex), true)).toString('base64url'),
      vector.publicKeyB64url
    );
  }
);
