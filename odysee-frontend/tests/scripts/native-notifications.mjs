import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  createNativeNotificationInbox,
  enabledNotificationSubscriptions,
  nativeReplyNotifications,
  notificationReceiptMessage,
  notificationReceiptEnvelope,
  parseNotificationReceipt,
  NATIVE_NOTIFICATION_RECEIPT_SCHEMA,
} from '../../ui/util/nativeNotifications.ts';
import { NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES } from '../../ui/util/nativePreferences.ts';
import { decryptWeavemailEnvelope, encryptWeavemailEnvelope } from '../../ui/util/weavemail.ts';

const id = (letter) => letter.repeat(43);
const viewer = { id: id('p'), owner: id('o') };
const creator = { id: id('c'), owner: id('a') };
const now = Date.now() - 5000;
// The viewer's follow of the creator, with the bell on since `enabled_at`.
const follow = {
  channel_id: creator.id,
  uri: `lbry://@creator#${creator.id}`,
  name: 'creator',
  notifications_disabled: false,
  enabled_at: now - 10000,
};
// A comment's ID is its reference's.
const parent = {
  comment_id: id('m'),
  hyperbeam_owner: viewer.owner,
  channel_id: viewer.id,
  claim_id: id('v'),
  timestamp: Math.floor(now / 1000) - 20,
  state: 'active',
  comment: 'Parent',
};
const reply = {
  ...parent,
  comment_id: id('r'),
  hyperbeam_owner: creator.owner,
  channel_id: creator.id,
  channel_url: `lbry://@creator#${creator.id}`,
  parent_id: parent.comment_id,
  timestamp: Math.floor(now / 1000),
  comment: 'Reply',
};
const claim = {
  permanent_url: `lbry://immutable_${id('v')}`,
  value_type: 'stream',
  value: { title: 'Video', source: { media_type: 'video/mp4' } },
};
// Each owner's Gateway Wallet, as an RSA-4096 JWK.
const wallets = new Map([
  [viewer.owner, await walletKeyfile()],
  [creator.owner, await walletKeyfile()],
]);

async function walletKeyfile() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt']
  );
  const { alg: _alg, key_ops: _keyOps, ext: _ext, ...keyfile } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return keyfile;
}

function fixture() {
  let identity = viewer;
  const records = new Map();
  const indexed = new Set();
  const writes = [];
  const controls = {
    follows: [follow],
    comments: [parent, reply],
    queryFailure: false,
    delayReceipts: false,
    writeFailure: false,
    claim,
    indexJunk: [],
  };
  const readRecord = (messageId, payload, owner) => ({ messageId, payload, owner, committers: [owner] });
  // The creator's channel: a reference init naming its profile item.
  records.set(id('h'), readRecord(id('h'), { type: 'channel', name: 'creator' }, creator.owner));
  records.set(
    creator.id,
    readRecord(
      creator.id,
      { device: 'reference@1.0', 'reference-value': id('h'), timestamp: now - 30000 },
      creator.owner
    )
  );
  const upload = {
    type: 'video',
    title: 'Video',
    name: 'video',
    'media-type': 'video/mp4',
    'channel-id': creator.id,
    'data-id': id('d'),
  };
  records.set(id('u'), readRecord(id('u'), upload, creator.owner));
  records.set(
    id('v'),
    readRecord(id('v'), { device: 'reference@1.0', 'reference-value': id('u'), timestamp: now }, creator.owner)
  );
  indexed.add(id('u'));
  indexed.add(id('v'));
  const ports = {
    account: () => identity?.id,
    identity: async () => identity,
    follows: async () => controls.follows,
    ownComments: async () => [parent],
    comments: async () => controls.comments,
    claim: async () => controls.claim,
    channel: async (key) => {
      const init = records.get(key);
      const item = init && records.get(init.payload['reference-value']);
      return item?.payload.type === 'channel' && item.owner === init.owner
        ? { owner: init.owner, name: item.payload.name }
        : null;
    },
    channelUri: (channelId, name) => `lbry://@${name}#${channelId}`,
    query: async (selectors) => {
      if (controls.queryFailure) throw Error('Query unavailable');
      return [...indexed]
        .filter((key) =>
          Object.entries(selectors).every(([field, value]) => records.get(key)?.payload[field] === value)
        )
        .concat(controls.indexJunk);
    },
    read: async (key) => records.get(key) || null,
    encrypt: async (plaintext, owner) => {
      assert.equal(owner, identity.owner);
      const wallet = wallets.get(owner);
      return {
        ...(await encryptWeavemailEnvelope(plaintext, wallet.n, NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES)),
        owner,
      };
    },
    decrypt: async (envelope, owner) => {
      assert.equal(owner, identity.owner);
      return decryptWeavemailEnvelope(envelope, wallets.get(owner), NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES);
    },
    write: async (payload) => {
      if (controls.writeFailure) throw Error('Write unavailable');
      const messageId = randomBytes(32).toString('base64url');
      records.set(messageId, readRecord(messageId, payload, identity.owner));
      writes.push(payload);
      if (!controls.delayReceipts) indexed.add(messageId);
      return messageId;
    },
  };
  return {
    ports,
    records,
    indexed,
    writes,
    controls,
    inbox: createNativeNotificationInbox(ports),
    setIdentity: (value) => {
      identity = value;
    },
  };
}

test('bell opt-in takes native channels followed with the bell on, since it went on', () => {
  assert.deepEqual(enabledNotificationSubscriptions([follow]), [follow]);
  assert.equal(enabledNotificationSubscriptions([{ ...follow, notifications_disabled: true }]).length, 0);
  assert.equal(enabledNotificationSubscriptions([{ ...follow, enabled_at: undefined }]).length, 0);
  const legacy = 'abcdef0123456789abcdef0123456789abcdef01';
  assert.equal(enabledNotificationSubscriptions([{ ...follow, channel_id: legacy }]).length, 0, 'legacy channel');
});

test('reply IDs survive edits; self, hidden, unrelated and cyclic threads do not notify', () => {
  const project = (comments) => nativeReplyNotifications(comments, viewer, claim);
  assert.equal(project([parent, reply])[0].id, `reply:${reply.comment_id}`);
  const edit = { ...reply, comment: 'Edited', updated_at: reply.timestamp + 1 };
  assert.equal(project([parent, edit])[0].id, `reply:${reply.comment_id}`);
  for (const patch of [
    { hidden: true },
    { blocked: true },
    { hyperbeam_owner: viewer.owner },
    { parent_id: id('z') },
    { claim_id: id('z') },
  ]) {
    assert.equal(project([parent, { ...reply, ...patch }]).length, 0);
  }
  assert.equal(project([{ ...parent, hidden: true }, reply]).length, 0);
  assert.equal(project([{ ...parent, parent_id: reply.comment_id }, reply]).length, 0);
});

test('inbox joins sources and persists private monotonic receipts across reload, tabs and index lag', async () => {
  const f = fixture();
  const list = await f.inbox.list();
  assert.equal(list.length, 2);
  assert.equal(
    list.every((item) => !item.is_read && !item.is_seen),
    true
  );
  f.controls.delayReceipts = true;
  await Promise.all([
    f.inbox.update([`reply:${reply.comment_id}`], 'read'),
    f.inbox.update([`upload:${id('v')}`], 'seen'),
  ]);
  assert.equal(
    (await f.inbox.list()).filter((item) => item.is_read).length,
    1,
    'acknowledged write survives query lag'
  );
  for (const payload of f.writes) {
    const publicText = JSON.stringify(payload);
    assert.equal(publicText.includes(reply.comment_id), false);
    assert.equal(publicText.includes('plaintext'), false);
    assert.equal(publicText.includes(viewer.id), false);
    assert.equal(publicText.includes('cookie'), false);
    assert.equal(publicText.includes('operation'), false);
  }
  for (const [key, record] of f.records)
    if (record.payload.schema === NATIVE_NOTIFICATION_RECEIPT_SCHEMA) f.indexed.add(key);
  const reloaded = createNativeNotificationInbox(f.ports);
  assert.equal((await reloaded.list()).filter((item) => item.is_read).length, 1);
  assert.equal(
    (await reloaded.list()).every((item) => item.is_seen),
    true
  );
  f.controls.delayReceipts = false;
  await reloaded.update([`upload:${id('v')}`], 'dismiss');
  assert.equal((await f.inbox.list()).length, 1, 'another tab dismissal joins without losing read state');
  assert.equal((await f.inbox.list())[0].is_read, true);
});

test('discovery cannot forge channel ownership, recipient or upload time', async () => {
  const f = fixture();
  const item = f.records.get(id('u'));
  item.owner = viewer.owner;
  assert.equal((await f.inbox.list()).length, 1);
  item.owner = creator.owner;
  const record = f.records.get(id('v'));
  record.owner = viewer.owner;
  assert.equal((await f.inbox.list()).length, 1);
  record.owner = creator.owner;
  f.records.set(id('w'), { ...record, messageId: id('w'), payload: { ...record.payload, 'reference-id': id('v') } });
  f.indexed.add(id('w'));
  assert.equal((await f.inbox.list()).length, 2, 'an edit is not a new upload');
  record.payload.timestamp = follow.enabled_at - 1000;
  assert.equal((await f.inbox.list()).length, 1);
  record.payload.timestamp = Date.now() + 60000;
  assert.equal((await f.inbox.list()).length, 1);
  record.payload.timestamp = Math.floor(follow.enabled_at / 1000) * 1000;
  assert.equal((await f.inbox.list()).length, 2, 'upload and opt-in have second-granularity compatibility');
  f.controls.indexJunk = [id('u')];
  assert.equal((await f.inbox.list()).length, 2, 'a wrong-family receipt candidate is not decrypted');
});

test('failures remain failures and cannot acknowledge an unpersisted read', async () => {
  const f = fixture();
  f.controls.queryFailure = true;
  await assert.rejects(f.inbox.list(), /Query unavailable/);
  f.controls.queryFailure = false;
  f.controls.writeFailure = true;
  await assert.rejects(f.inbox.update([`reply:${reply.comment_id}`], 'read'), /Write unavailable/);
  assert.equal(
    (await f.inbox.list()).every((item) => !item.is_read),
    true
  );
  await assert.rejects(f.inbox.update(['invalid'], 'read'), /Invalid/);
});

test('receipt envelope and plaintext bind the verified owner, family and profile', async () => {
  const f = fixture();
  const plaintext = JSON.stringify({
    schema: NATIVE_NOTIFICATION_RECEIPT_SCHEMA,
    profile: viewer.id,
    operation: 'read',
    ids: [`reply:${reply.comment_id}`],
  });
  const payload = notificationReceiptMessage(await f.ports.encrypt(plaintext, viewer.owner), Date.now());
  const verified = { payload, messageId: id('b'), owner: viewer.owner, committers: [viewer.owner] };
  assert.ok(notificationReceiptEnvelope(verified, viewer.owner));
  assert.equal(notificationReceiptEnvelope({ ...verified, owner: creator.owner }, viewer.owner), null);
  assert.equal(
    notificationReceiptEnvelope(
      { ...verified, payload: { ...payload, schema: 'odysee-preferences@1.0' } },
      viewer.owner
    ),
    null
  );
  assert.equal(parseNotificationReceipt(plaintext, creator.id), null);
  assert.equal(parseNotificationReceipt('{}', viewer.id), null);
});

test('concurrent refreshes share discovery, including the first account load', async () => {
  const f = fixture();
  let release;
  let started;
  const loading = new Promise((resolve) => {
    started = resolve;
  });
  f.ports.ownComments = () =>
    new Promise((resolve) => {
      release = () => resolve([parent]);
      started();
    });
  const first = f.inbox.list();
  await loading;
  const second = f.inbox.list();
  assert.equal(first, second);
  release();
  assert.equal((await first).length, 2);
});

test('wrong exact receipt readback never acknowledges a save, and missing indexed receipts fail closed', async () => {
  const f = fixture();
  f.controls.delayReceipts = true;
  const write = f.ports.write;
  f.ports.write = async () =>
    write(
      notificationReceiptMessage(
        await f.ports.encrypt(
          JSON.stringify({
            schema: NATIVE_NOTIFICATION_RECEIPT_SCHEMA,
            profile: viewer.id,
            operation: 'seen',
            ids: [`reply:${reply.comment_id}`],
          }),
          viewer.owner
        ),
        Date.now()
      )
    );
  await assert.rejects(f.inbox.update([`reply:${reply.comment_id}`], 'read'), /readback failed/);
  assert.equal(
    (await f.inbox.list()).every((item) => !item.is_read && !item.is_seen),
    true
  );
  f.controls.indexJunk = [id('z')];
  await assert.rejects(f.inbox.list(), /could not be verified/);
});

test('large read operations persist every ID in bounded encrypted receipt batches', async () => {
  const f = fixture();
  const ids = Array.from({ length: 201 }, (_, index) => `reply:batch-reference-${index}`);
  await f.inbox.update(ids, 'read');
  assert.equal(f.writes.length, 2);
  const stored = await Promise.all(f.writes.map((payload) => f.ports.decrypt(payload, viewer.owner)));
  assert.deepEqual(
    stored.flatMap((plaintext) => JSON.parse(plaintext).ids),
    ids
  );
});

test('account changes discard cached plaintext and reject an in-flight private write', async () => {
  const f = fixture();
  await f.inbox.update([`reply:${reply.comment_id}`], 'read');
  f.setIdentity(creator);
  assert.equal((await f.inbox.list()).length, 0);
  f.setIdentity(viewer);
  const originalEncrypt = f.ports.encrypt;
  f.ports.encrypt = async (plaintext, owner) => {
    const envelope = await originalEncrypt(plaintext, owner);
    f.setIdentity(creator);
    return envelope;
  };
  await assert.rejects(f.inbox.update([`upload:${id('v')}`], 'read'), /account changed/);
  assert.equal(f.writes.length, 1);
  f.setIdentity(null);
  await assert.rejects(f.inbox.list(), /Sign in/);
});
