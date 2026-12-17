import assert from 'node:assert/strict';

import {
  NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES,
  NATIVE_PREFERENCE_REFERENCE_TYPE,
  canonicalNativePreferenceReference,
  latestNativePreferenceState,
  nativePreferencePlaintext,
  nativePreferenceReferenceInitMessage,
  nativePreferenceReferenceSetMessage,
  nativePreferenceSnapshotMessage,
  normalizeNativePreferenceReference,
  normalizeNativePreferenceSnapshot,
  normalizeNativePreferenceValue,
  parseNativePreferencePlaintext,
  projectNativePreferenceReference,
} from '../../ui/util/nativePreferences.ts';
import { decryptWeavemailEnvelope, encryptWeavemailEnvelope } from '../../ui/util/weavemail.ts';

const owner = id('o');
const snapshotId = id('s');
const nextSnapshotId = id('n');
// An Arweave-shaped wallet keyfile (RSA-4096 JWK) plays the owner's Gateway Wallet.
const wallet = await walletKeyfile();
const secret = nativePreferencePlaintext({
  shared: { type: 'object', version: '0.1', value: { settings: { theme: 'dark' } } },
});
const envelope = {
  ...(await encryptWeavemailEnvelope(secret, wallet.n, NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES)),
  owner,
};

const snapshotMessage = nativePreferenceSnapshotMessage(envelope, 100);
const snapshot = normalizeNativePreferenceSnapshot({
  ...snapshotMessage,
  message_id: snapshotId,
  'hyperbeam-owner': owner,
});
assert.ok(snapshot);
assert.equal(snapshot.encrypted_for, owner);
assert.equal(JSON.stringify(snapshotMessage).includes('theme'), false, 'public snapshots carry ciphertext only');
assert.equal(
  await decryptWeavemailEnvelope(snapshot, wallet, NATIVE_PREFERENCE_MAX_PLAINTEXT_BYTES),
  secret,
  'the owner wallet opens the stored snapshot in the browser'
);
assert.throws(
  () => nativePreferenceSnapshotMessage({ ...envelope, encrypted_tag: 'invalid' }, 100),
  /envelope is invalid/
);
assert.equal(
  normalizeNativePreferenceSnapshot({ ...snapshotMessage, message_id: snapshotId, 'hyperbeam-owner': id('x') }),
  null,
  'the encrypted recipient must be the verified committer'
);

const shared = normalizeNativePreferenceValue(
  'shared',
  JSON.stringify({
    type: 'object',
    version: '0.1',
    value: {
      settings: { theme: 'dark', show_mature: true },
      tags: ['science'],
      sharing_3P: false,
      subscriptions: ['lbry://@must-not-shadow-native'],
      blocked: ['private-block'],
      unpublishedCollections: { private: { title: 'must stay local' } },
    },
  })
);
assert.deepEqual(shared.value.settings, { theme: 'dark', show_mature: true });
assert.deepEqual(shared.value.tags, ['science']);
assert.equal(shared.value.sharing_3P, undefined, 'the retired analytics choice is not synced');
assert.equal(shared.value.subscriptions, undefined, 'native follows remain authoritative outside preferences');
assert.equal(shared.value.blocked, undefined, 'unsupported moderation state is not synced as a preference');
assert.equal(shared.value.unpublishedCollections, undefined, 'private drafts remain local');

const plaintext = nativePreferencePlaintext({ shared, 'enable-sync': true });
assert.deepEqual(parseNativePreferencePlaintext(plaintext), { shared, 'enable-sync': true });
assert.throws(() => nativePreferencePlaintext({ arbitrary: true }), /Unsupported native preference key/);
assert.throws(() => normalizeNativePreferenceValue('enable-sync', 'yes'), /must be boolean/);
assert.throws(
  () =>
    normalizeNativePreferenceValue('shared', {
      type: 'object',
      version: '0.1',
      value: { settings: undefined },
    }),
  /JSON-compatible/
);

const initMessage = nativePreferenceReferenceInitMessage(snapshotId, 100, owner);
assert.deepEqual(initMessage, {
  device: 'reference@1.0',
  'reference-type': NATIVE_PREFERENCE_REFERENCE_TYPE,
  'preference-owner': owner,
  'reference-value': snapshotId,
  timestamp: 100,
});
assert.throws(() => nativePreferenceReferenceInitMessage('invalid', 100, owner), /reference fields are invalid/);
assert.throws(() => nativePreferenceReferenceInitMessage(snapshotId, 100, 'invalid'), /reference fields are invalid/);
assert.throws(() => nativePreferenceReferenceSetMessage('invalid', snapshotId, 101, owner), /reference ID is invalid/);
const init = reference(initMessage, id('r'), owner);
const update = reference(
  nativePreferenceReferenceSetMessage(init.reference_id, nextSnapshotId, 101, owner),
  id('u'),
  owner
);
assert.equal(projectNativePreferenceReference(init, [update]).reference_value, nextSnapshotId);

const foreign = reference(
  nativePreferenceReferenceSetMessage(init.reference_id, id('f'), 999, id('x')),
  id('a'),
  id('x')
);
assert.equal(projectNativePreferenceReference(init, [update, foreign]).reference_value, nextSnapshotId);

const conflict = reference(nativePreferenceReferenceSetMessage(init.reference_id, id('c'), 101, owner), id('b'), owner);
assert.equal(
  projectNativePreferenceReference(init, [update, conflict]).reference_value,
  nextSnapshotId,
  'of equal timestamps the earliest in discovery order wins, as in dev_reference.erl'
);
assert.equal(projectNativePreferenceReference(init, [conflict, update]).reference_value, id('c'));

const laterDuplicateInit = reference(nativePreferenceReferenceInitMessage(id('d'), 200, owner), id('z'), owner);
assert.equal(
  canonicalNativePreferenceReference([laterDuplicateInit, init], owner)?.message_id,
  init.message_id,
  'the oldest same-owner init is the deterministic canonical preference reference'
);
assert.equal(
  normalizeNativePreferenceReference({ ...initMessage, message_id: id('q'), 'hyperbeam-owner': id('x') }),
  null,
  'the queryable preference owner must match the verified committer'
);

const initialState = { reference: init, snapshot, preferences: { shared } };
const localUpdateState = {
  reference: update,
  snapshot: { ...snapshot, message_id: nextSnapshotId, updated_at: 101 },
  preferences: { shared, 'enable-sync': true },
};
assert.equal(
  latestNativePreferenceState(initialState, localUpdateState),
  localUpdateState,
  'a verified local update wins while the discovery index still returns the older reference'
);
assert.equal(
  latestNativePreferenceState(null, localUpdateState),
  localUpdateState,
  'a verified local init remains authoritative until the discovery index catches up'
);

console.log('native preference contract tests passed');

function reference(message, messageId, messageOwner) {
  const normalized = normalizeNativePreferenceReference({
    ...message,
    message_id: messageId,
    'hyperbeam-owner': messageOwner,
  });
  assert.ok(normalized);
  return normalized;
}

async function walletKeyfile() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt']
  );
  const { alg: _alg, key_ops: _keyOps, ext: _ext, ...keyfile } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return keyfile;
}

function id(character) {
  return character.repeat(43);
}
