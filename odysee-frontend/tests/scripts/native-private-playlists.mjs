import assert from 'node:assert/strict';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';

import {
  NATIVE_PRIVATE_PLAYLIST_ENCRYPTION_FORMAT,
  NATIVE_PRIVATE_PLAYLIST_PAYLOAD_SCHEMA,
  NATIVE_PRIVATE_PLAYLIST_PURPOSE,
  NATIVE_PRIVATE_PLAYLIST_SCHEMA,
  NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES,
  nativePrivatePlaylistPlaintext,
  nativePrivatePlaylistSnapshotMessage,
  normalizeNativePrivatePlaylistEnvelope,
  normalizeNativePrivatePlaylistSnapshot,
  parseNativePrivatePlaylistPlaintext,
} from '../../ui/util/nativePrivatePlaylists.ts';
import { NATIVE_PLAYLIST_SIGNATURE_SCOPE } from '../../ui/util/nativePlaylists.ts';
import { decryptWeavemailEnvelope, encryptWeavemailEnvelope } from '../../ui/util/weavemail.ts';
import { recipient, unwrapper } from './stock-writes.mjs';
import { testWallet } from './test-wallet.mjs';

const owner = id('o');
const profileId = id('p');
const snapshotId = id('s');
const secretTitle = 'Encrypted road trip';
const secretItem = id('i');
const publicShape = {
  schema: 'odysee-playlist@1.0',
  type: 'playlist',
  'profile-id': profileId,
  'profile-name': 'Private owner',
  title: secretTitle,
  description: 'Only the owner should see this.',
  'thumbnail-url': 'https://example.com/private.jpg',
  'tags-json': JSON.stringify(['private']),
  'languages-json': JSON.stringify(['en']),
  'items-json': JSON.stringify([secretItem]),
  'item-count': 1,
  'created-at': 100,
  'updated-at': 101,
  'signature-scope': NATIVE_PLAYLIST_SIGNATURE_SCOPE,
};
const plaintext = nativePrivatePlaylistPlaintext(publicShape);
const parsedPayload = JSON.parse(plaintext);
assert.equal(parsedPayload.schema, NATIVE_PRIVATE_PLAYLIST_PAYLOAD_SCHEMA);

// The owner's wallet: a real RSA key behind the wallet's decrypt.
const wallet = testWallet();
const sealed = await encryptWeavemailEnvelope(
  plaintext,
  await recipient(wallet),
  NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
);
assert.equal(sealed.key_wrap, 'rsa-oaep-permawebos');
assert.equal(
  await decryptWeavemailEnvelope(sealed, unwrapper(wallet), NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES),
  plaintext,
  "the owner's wallet must open the WeaveMail envelope"
);

// Interoperability with independent RSA-OAEP/AES-GCM primitives in both
// directions, with the label PermawebOS gives the page's ciphertext and, for
// Wander, with none.
const label = Buffer.from('permawebos:dapp-oaep:v1:odysee-private-v1');
const publicKey = createPublicKey({ key: { kty: 'RSA', n: wallet.key.n, e: wallet.key.e }, format: 'jwk' });
const privateKey = createPrivateKey({ key: wallet.key, format: 'jwk' });
const contentKey = Buffer.from(
  privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: label },
    Buffer.from(sealed.encrypted_key, 'base64url')
  ).toString(),
  'base64url'
);
const nodeDecipher = createDecipheriv('aes-256-gcm', contentKey, Buffer.from(sealed.encrypted_iv, 'base64url'));
nodeDecipher.setAuthTag(Buffer.from(sealed.encrypted_tag, 'base64url'));
assert.equal(
  Buffer.concat([nodeDecipher.update(Buffer.from(sealed.ciphertext, 'base64url')), nodeDecipher.final()]).toString(),
  plaintext,
  'the browser envelope must open with the independent WeaveMail RSA/AES primitives'
);

const nodeContentKey = randomBytes(32);
const nodeIv = randomBytes(12);
const nodeCipher = createCipheriv('aes-256-gcm', nodeContentKey, nodeIv);
const nodeCiphertext = Buffer.concat([nodeCipher.update(plaintext), nodeCipher.final()]);
const nodeEnvelope = (wrap, oaepLabel) => ({
  ciphertext: nodeCiphertext.toString('base64url'),
  encrypted_key: publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel },
    Buffer.from(nodeContentKey.toString('base64url'))
  ).toString('base64url'),
  encrypted_iv: nodeIv.toString('base64url'),
  encrypted_tag: nodeCipher.getAuthTag().toString('base64url'),
  key_wrap: wrap,
});
assert.equal(
  await decryptWeavemailEnvelope(
    nodeEnvelope('rsa-oaep-permawebos', label),
    unwrapper(wallet),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  ),
  plaintext,
  'the browser client must open an independently generated WeaveMail envelope'
);
const wander = { ...wallet, flavor: 'wander', provider: { ...wallet.provider } };
wander.provider.decrypt = async (data, options) => {
  assert.deepEqual(options, { name: 'RSA-OAEP' });
  return privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(data)
  );
};
assert.equal((await recipient(wander)).wrap, 'rsa-oaep');
assert.equal(
  await decryptWeavemailEnvelope(
    nodeEnvelope('rsa-oaep', undefined),
    unwrapper(wander),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  ),
  plaintext,
  'Wander opens an envelope wrapped without a label'
);
await assert.rejects(
  decryptWeavemailEnvelope(
    nodeEnvelope('rsa-oaep', label),
    unwrapper(wander),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  ),
  /failed authentication/,
  'a key wrapped under one label does not open under another'
);
assert.equal(
  normalizeNativePrivatePlaylistEnvelope({ ...sealed, key_wrap: undefined, owner }),
  null,
  'an envelope that does not say how its key is wrapped is refused'
);

// A secp256k1 account: ECIES to its key, opened by its wallet.
const curveWallet = testWallet('secp256k1');
const curveSealed = await encryptWeavemailEnvelope(
  plaintext,
  await recipient(curveWallet),
  NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
);
assert.equal(curveSealed.key_wrap, 'ecies-secp256k1');
assert.equal(
  await decryptWeavemailEnvelope(curveSealed, unwrapper(curveWallet), NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES),
  plaintext
);
await assert.rejects(
  decryptWeavemailEnvelope(
    curveSealed,
    unwrapper(testWallet('secp256k1')),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  ),
  /failed authentication/,
  'another secp256k1 account must not decrypt the envelope'
);

const envelope = normalizeNativePrivatePlaylistEnvelope({
  ...sealed,
  'encryption-format': NATIVE_PRIVATE_PLAYLIST_ENCRYPTION_FORMAT,
  purpose: NATIVE_PRIVATE_PLAYLIST_PURPOSE,
  owner,
});
assert.ok(envelope);

const committedMessage = nativePrivatePlaylistSnapshotMessage(envelope);
const committedJson = JSON.stringify(committedMessage);
assert.equal(committedMessage.schema, NATIVE_PRIVATE_PLAYLIST_SCHEMA);
assert.equal(committedMessage['encrypted-for'], owner);
assert.equal(committedJson.includes(secretTitle), false, 'the committed snapshot must not reveal the title');
assert.equal(committedJson.includes(secretItem), false, 'the committed snapshot must not reveal an item ID');
assert.equal(committedJson.includes(profileId), false, 'the committed snapshot must not reveal the profile ID');
assert.equal(committedJson.includes(wallet.key.d), false, 'the committed snapshot must not carry the wallet');

const snapshot = normalizeNativePrivatePlaylistSnapshot({
  ...committedMessage,
  message_id: snapshotId,
  'hyperbeam-owner': owner,
});
assert.ok(snapshot);
const playlist = parseNativePrivatePlaylistPlaintext(plaintext, snapshot);
assert.ok(playlist);
assert.equal(playlist.title, secretTitle);
assert.deepEqual(playlist.items, [secretItem]);
assert.equal(playlist.owner, owner);
assert.equal(playlist.visibility, 'private');
assert.equal(playlist.storage_schema, NATIVE_PRIVATE_PLAYLIST_SCHEMA);

await assert.rejects(
  decryptWeavemailEnvelope(sealed, unwrapper(testWallet()), NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES),
  /failed authentication/,
  'another wallet must not decrypt the envelope'
);
await assert.rejects(
  decryptWeavemailEnvelope(
    { ...sealed, ciphertext: tamper(sealed.ciphertext) },
    unwrapper(wallet),
    NATIVE_PRIVATE_PLAYLIST_MAX_PLAINTEXT_BYTES
  ),
  /failed authentication/,
  'modified ciphertext must fail authentication'
);

assert.equal(
  normalizeNativePrivatePlaylistSnapshot({
    ...committedMessage,
    message_id: snapshotId,
    'hyperbeam-owner': id('x'),
  }),
  null,
  'the encrypted-for owner must match the verified message committer'
);
assert.equal(
  parseNativePrivatePlaylistPlaintext(plaintext.slice(0, -1), snapshot),
  null,
  'malformed plaintext fails closed'
);
assert.equal(
  parseNativePrivatePlaylistPlaintext(JSON.stringify({ ...parsedPayload, schema: 'wrong-schema' }), snapshot),
  null,
  'a cross-domain plaintext payload fails closed'
);

console.log('native wallet-keyed private playlist envelope tests passed');

function tamper(value) {
  return `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`;
}

function id(character) {
  return character.repeat(43);
}
