import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DataItem } from 'warp-arbundles';

import {
  isNativeMessageId,
  ownerAddress,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
} from '../../ui/util/nativeMessageVerification.ts';
import { testWallet } from './test-wallet.mjs';

const messageId = 'a'.repeat(43);
assert.equal(isNativeMessageId(messageId), true);
assert.equal(isNativeMessageId('short'), false);
const profile = 'Qa0Au9iRIvRa2MwtxdddcPTv2wSXEmlGLkK9-HQMyfY';
const owner = 'lBdZtRu7TbxWJO7RsWjgw5qijUikjckg00xN4c6sE6k';
const bytes = readFileSync(new URL(`../fixtures/native/${profile}.ans104`, import.meta.url));
const dependencies = { loadItem: async () => bytes };
const verified = await verifyNativeMessage(`/${profile}`, dependencies);
assert.equal(verified.messageId, profile);
assert.deepEqual({ ...verified.payload }, { type: 'channel', name: 'viewer-mxlrrqmi' });
assert.equal(verified.owner, owner);
assert.deepEqual(verified.committers, [owner]);
assert.equal(await verifyNativeMessage(messageId, dependencies), null);

// Each account type's item names its account by the address its wallet gives:
// the SHA-256 of the RSA modulus (type 1), or of the compressed secp256k1 key
// (type 3), whose node committer is a `did:pkh`.
for (const kind of ['rsa', 'secp256k1']) {
  const wallet = testWallet(kind);
  const signed = await wallet.provider.signDataItem({
    data: new TextEncoder().encode('viewer'),
    tags: [
      { name: 'type', value: 'channel' },
      { name: 'name', value: 'viewer' },
    ],
  });
  const item = new DataItem(Buffer.from(signed));
  assert.equal(item.signatureType, kind === 'rsa' ? 1 : 3);
  assert.equal(await ownerAddress(item.rawOwner, item.signatureType), wallet.address);
  const result = await verifyNativeMessage(await item.id, { loadItem: async () => signed });
  assert.equal(result.owner, wallet.address);
  assert.deepEqual({ ...result.payload }, { type: 'channel', name: 'viewer', data: 'viewer' });
  if (kind === 'rsa') assert.deepEqual(result.committers, [wallet.address]);
  else assert.match(result.committers[0], /^uri-did-pkh-eip155-1-0x[0-9a-f]{40}$/);
  const forged = Buffer.from(signed);
  forged[forged.length - 1] ^= 1;
  assert.equal(await verifyNativeMessage(await item.id, { loadItem: async () => forged }), null);
}
assert.throws(() => ownerAddress(new Uint8Array(33).fill(2), 3), /Invalid secp256k1 owner/);
assert.equal(await verifyNativeMessage(profile, { loadItem: async () => null }), null);
assert.equal(verifiedNativeOwnerMatches('owner-a', 'owner-a'), true);
assert.equal(verifiedNativeOwnerMatches('owner-b', 'owner-a'), false);
assert.equal(verifiedNativeOwnerMatches('owner-a', null), false);

let invalidCalled = false;
assert.equal(
  await verifyNativeMessage('not-an-id', {
    loadItem: async () => ((invalidCalled = true), bytes),
  }),
  null
);
assert.equal(invalidCalled, false);

console.log('native message verification tests passed');
