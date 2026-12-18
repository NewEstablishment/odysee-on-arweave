import * as stock from './stock-writes.mjs';
import assert from 'node:assert/strict';

import {
  NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES,
  NATIVE_PREFERENCE_REFERENCE_TYPE,
  nativePreferencePlaintext,
  nativePreferenceReferenceInitMessage,
  nativePreferenceReferenceSetMessage,
  nativePreferenceSnapshotMessage,
  normalizeNativePreferenceReference,
  normalizeNativePreferenceSnapshot,
  parseNativePreferencePlaintext,
  projectNativePreferenceReference,
} from '../../ui/util/nativePreferences.ts';
import { decryptWeavemailEnvelope, encryptWeavemailEnvelope } from '../../ui/util/weavemail.ts';

const nodeBase = String(process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18801').replace(/\/+$/, '');
const write = stock.writeMessage.bind(null, nodeBase);
const verified = stock.verified.bind(null, nodeBase);
const owner = stock.owner.bind(null, nodeBase);
const now = Date.now();
const profileA = await stock.writeChannel(nodeBase, `preference-a-${now}`);
const profileB = await stock.writeChannel(nodeBase, `preference-b-${now}`);
const ownerA = await owner(profileA.id);
const ownerB = await owner(profileB.id);
assert.notEqual(ownerA, ownerB);

// Snapshots are sealed to the owner's account key and opened by its wallet,
// as for private playlists.
const walletA = profileA.wallet;
const walletB = profileB.wallet;

const firstPreferences = {
  shared: {
    type: 'object',
    version: '0.1',
    value: {
      settings: { theme: 'dark', language: 'en' },
      tags: ['science'],
      lastViewedAnnouncement: 7,
    },
  },
  'enable-sync': true,
};
const firstSnapshot = await write(
  nativePreferenceSnapshotMessage(await encrypt(firstPreferences, walletA, ownerA), now),
  profileA.wallet
);
assert.equal(await verified(firstSnapshot.id), true);
assert.equal(await owner(firstSnapshot.id), ownerA);
const firstSnapshotRecord = await hydrateSnapshot(firstSnapshot.id);
assert.equal(firstSnapshotRecord?.owner, ownerA);
const firstSnapshotPayload = unwrap(await read(firstSnapshot.id));
assert.equal(JSON.stringify(firstSnapshotPayload).includes('science'), false, 'stored snapshots carry ciphertext only');
assert.equal(firstSnapshotPayload.plaintext, undefined);
assert.equal(firstSnapshotPayload.shared, undefined);

const referenceInit = await write(nativePreferenceReferenceInitMessage(firstSnapshot.id, now, ownerA), profileA.wallet);
assert.equal(await verified(referenceInit.id), true);
assert.equal(await owner(referenceInit.id), ownerA);

assert.deepEqual(parseNativePreferencePlaintext(await decrypt(firstSnapshotRecord, walletA)), firstPreferences);
await assert.rejects(
  decrypt(firstSnapshotRecord, walletB),
  /failed authentication/,
  'another owner wallet must not decrypt the snapshot'
);
await assert.rejects(
  decrypt({ ...firstSnapshotRecord, ciphertext: tamper(firstSnapshotRecord.ciphertext) }, walletA),
  /failed authentication/,
  'authenticated encryption must reject modified ciphertext'
);

const secondPreferences = {
  shared: {
    type: 'object',
    version: '0.1',
    value: {
      settings: { theme: 'light', language: 'es' },
      tags: ['science', 'technology'],
      lastViewedAnnouncement: 8,
    },
  },
  'enable-sync': true,
};
const secondSnapshot = await write(
  nativePreferenceSnapshotMessage(await encrypt(secondPreferences, walletA, ownerA), now + 1),
  profileA.wallet
);
const referenceSet = await write(
  nativePreferenceReferenceSetMessage(referenceInit.id, secondSnapshot.id, now + 1, ownerA),
  profileA.wallet
);
assert.equal(await verified(secondSnapshot.id), true);
assert.equal(await verified(referenceSet.id), true);
assert.equal(await owner(secondSnapshot.id), ownerA);
assert.equal(await owner(referenceSet.id), ownerA);

const foreignSnapshot = await write(
  nativePreferenceSnapshotMessage(await encrypt(firstPreferences, walletB, ownerB), now + 2),
  profileB.wallet
);
const foreignReference = await write(
  nativePreferenceReferenceInitMessage(foreignSnapshot.id, now + 2, ownerB),
  profileB.wallet
);

const referencePaths = await queryUntilTimestamps(
  {
    'reference-type': NATIVE_PREFERENCE_REFERENCE_TYPE,
    'preference-owner': ownerA,
  },
  [now, now + 1]
);
assert.equal(
  referencePaths.includes(`/${foreignReference.id}`) || referencePaths.includes(foreignReference.id),
  false,
  "owner-scoped preference discovery must not return another signed-in user's reference"
);
const references = (await Promise.all(referencePaths.map(hydrateReference))).filter(Boolean);
const init = references.find((reference) => reference.message_id === referenceInit.id);
assert.equal(init?.is_init, true);
const head = projectNativePreferenceReference(init, references);
assert.equal(head.reference_id, referenceInit.id, 'the stable preference identity is the init reference');
assert.equal(head.reference_value, secondSnapshot.id, 'the valid newer set selects the latest snapshot');
assert.equal(head.owner, ownerA);

const secondSnapshotRecord = await hydrateSnapshot(head.reference_value);
assert.deepEqual(parseNativePreferencePlaintext(await decrypt(secondSnapshotRecord, walletA)), secondPreferences);
assert.deepEqual(
  parseNativePreferencePlaintext(await decrypt(firstSnapshotRecord, walletA)),
  firstPreferences,
  'the first immutable snapshot remains exactly readable after the head moves'
);

console.log(
  JSON.stringify({
    owner: ownerA,
    foreign_owner: ownerB,
    first_snapshot_id: firstSnapshot.id,
    second_snapshot_id: secondSnapshot.id,
    preference_reference_id: referenceInit.id,
    reference_update_id: referenceSet.id,
    discovered_reference_locators: referencePaths,
    encrypted_at_rest: true,
    owner_wallet_decrypt_verified: true,
    immutable_history_verified: true,
  })
);

async function encrypt(preferences, wallet, owner) {
  return {
    ...(await encryptWeavemailEnvelope(
      nativePreferencePlaintext(preferences),
      await stock.recipient(wallet),
      NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES
    )),
    owner,
  };
}

function decrypt(snapshot, wallet) {
  return decryptWeavemailEnvelope(snapshot, stock.unwrapper(wallet), NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES);
}

function tamper(value) {
  const first = value[0] === 'A' ? 'B' : 'A';
  return `${first}${value.slice(1)}`;
}

async function hydrateSnapshot(id) {
  const payload = unwrap(await read(id));
  return normalizeNativePreferenceSnapshot({
    ...payload,
    message_id: id,
    'hyperbeam-owner': await owner(id),
  });
}

async function hydrateReference(id) {
  const payload = unwrap(await read(id));
  return normalizeNativePreferenceReference({
    ...payload,
    message_id: id,
    'hyperbeam-owner': await owner(id),
  });
}

async function read(id) {
  const response = await fetch(`${nodeBase}/~cache@1.0/read?read=${encodeURIComponent(id)}&accept-bundle=true`, {
    headers: { accept: 'application/json' },
  });
  const text = await response.text();
  assert.equal(response.ok, true, `read failed: ${response.status} ${text.slice(0, 500)}`);
  const parsed = parse(text);
  return parsed && typeof parsed === 'object'
    ? { ...Object.fromEntries(response.headers.entries()), ...parsed }
    : { ...Object.fromEntries(response.headers.entries()), body: parsed };
}

async function query(selectors) {
  const response = await fetch(`${nodeBase}/~query@1.0/only`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ ...selectors, only: Object.keys(selectors), return: 'paths' }),
  });
  const text = await response.text();
  assert.equal(response.ok, true, `query failed: ${response.status} ${text.slice(0, 500)}`);
  const payload = unwrap(parse(text));
  if (Array.isArray(payload)) return payload.map((path) => String(path).replace(/^\/+/, ''));
  return Object.keys(payload || {})
    .filter((key) => /^\d+$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => String(payload[key]).replace(/^\/+/, ''));
}

async function queryUntilTimestamps(selectors, expectedTimestamps) {
  let paths = [];
  let lastError;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    try {
      paths = await query(selectors);
      const timestamps = await Promise.all(paths.map(async (id) => Number(unwrap(await read(id)).timestamp)));
      if (expectedTimestamps.every((timestamp) => timestamps.includes(timestamp))) return paths;
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(
    `query did not discover every preference reference: ${JSON.stringify({
      selectors,
      expectedTimestamps,
      paths,
      lastError: lastError instanceof Error ? lastError.message : lastError,
    })}`
  );
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function unwrap(value) {
  if (value && typeof value === 'object' && value['ao-result'] === 'body') return unwrap(value.body);
  if (value && typeof value === 'object' && value.body !== undefined && Object.keys(value).length === 1) {
    return unwrap(value.body);
  }
  return typeof value === 'string' ? parse(value) : value;
}
