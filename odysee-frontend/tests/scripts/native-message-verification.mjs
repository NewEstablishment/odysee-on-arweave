import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  isNativeMessageId,
  nativeMessageVersionRef,
  nativeWriteId,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
} from '../../ui/util/nativeMessageVerification.ts';

const messageId = 'a'.repeat(43);
const subject = { committer: 'user', committed: ['name', 'type'] };
const transport = { committer: 'node', committed: ['hashpath'] };
const otherId = 'B'.repeat(43);
assert.equal(nativeWriteId({ commitments: { [otherId]: transport, [messageId]: subject } }), messageId);
assert.throws(() => nativeWriteId({ commitments: { [otherId]: transport } }));
assert.throws(() => nativeWriteId({ commitments: { [otherId]: subject, [messageId]: subject } }));
assert.throws(() => nativeWriteId({ commitments: { invalid: subject } }));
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

const referenceA = nativeMessageVersionRef();
const referenceB = nativeMessageVersionRef();
assert.ok(referenceA.length >= 32);
assert.notEqual(referenceA, referenceB);

console.log('native message verification tests passed');
