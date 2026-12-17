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
const committer = stock.committer.bind(null, nodeBase);
const now = Date.now();
const profileA = await stock.writeChannel(nodeBase, `preference-a-${now}`);
const profileB = await stock.writeChannel(nodeBase, `preference-b-${now}`);
const ownerA = await committer(profileA.id);
const ownerB = await committer(profileB.id);
assert.notEqual(ownerA, ownerB);

const anonymousExport = await fetch(`${nodeBase}/~secret@1.0/export`, {
  method: 'POST',
  headers: { accept: 'application/json', 'accept-bundle': 'true', 'content-type': 'application/json' },
  body: '{}',
});
assert.equal(anonymousExport.ok, false, 'only an authenticated cookie wallet exports its key');
// The recipient key is the owner's hosted wallet, exported by the node for the
// cookie that owns it, as for private playlists.
const walletA = await exportWallet(profileA.cookie, ownerA);
const walletB = await exportWallet(profileB.cookie, ownerB);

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
  profileA.cookie
);
assert.equal(await verified(firstSnapshot.id), true);
assert.equal(await committer(firstSnapshot.id), ownerA);
const firstSnapshotRecord = await hydrateSnapshot(firstSnapshot.id);
assert.equal(firstSnapshotRecord?.owner, ownerA);
const firstSnapshotPayload = unwrap(await read(firstSnapshot.id));
assert.equal(JSON.stringify(firstSnapshotPayload).includes('science'), false, 'stored snapshots carry ciphertext only');
assert.equal(firstSnapshotPayload.plaintext, undefined);
assert.equal(firstSnapshotPayload.shared, undefined);

const referenceInit = await write(nativePreferenceReferenceInitMessage(firstSnapshot.id, now, ownerA), profileA.cookie);
assert.equal(await verified(referenceInit.id), true);
assert.equal(await committer(referenceInit.id), ownerA);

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
  profileA.cookie
);
const referenceSet = await write(
  nativePreferenceReferenceSetMessage(referenceInit.id, secondSnapshot.id, now + 1, ownerA),
  profileA.cookie
);
assert.equal(await verified(secondSnapshot.id), true);
assert.equal(await verified(referenceSet.id), true);
assert.equal(await committer(secondSnapshot.id), ownerA);
assert.equal(await committer(referenceSet.id), ownerA);

const foreignSnapshot = await write(
  nativePreferenceSnapshotMessage(await encrypt(firstPreferences, walletB, ownerB), now + 2),
  profileB.cookie
);
const foreignReference = await write(
  nativePreferenceReferenceInitMessage(foreignSnapshot.id, now + 2, ownerB),
  profileB.cookie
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
      wallet.n,
      NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES
    )),
    owner,
  };
}

function decrypt(snapshot, wallet) {
  return decryptWeavemailEnvelope(snapshot, wallet, NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES);
}

async function exportWallet(cookie, expectedOwner) {
  const response = await fetch(`${nodeBase}/~secret@1.0/export`, {
    method: 'POST',
    headers: { accept: 'application/json', 'accept-bundle': 'true', 'content-type': 'application/json', cookie },
    body: '{}',
  });
  assert.equal(response.ok, true, 'the cookie owner must be able to export its hosted wallet');
  const exported = unwrap(parse(await response.text()));
  const wallets = (Array.isArray(exported) ? exported : Object.values(exported || {})).filter(
    (wallet) => wallet && typeof wallet.wallet === 'string'
  );
  assert.equal(wallets.length, 1, 'the export must contain exactly one wallet record');
  assert.equal(wallets[0].address, expectedOwner, 'the exported wallet must be the cookie owner');
  return JSON.parse(wallets[0].wallet);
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
    'hyperbeam-owner': await committer(id),
  });
}

async function hydrateReference(id) {
  const payload = unwrap(await read(id));
  return normalizeNativePreferenceReference({
    ...payload,
    message_id: id,
    'hyperbeam-owner': await committer(id),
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
