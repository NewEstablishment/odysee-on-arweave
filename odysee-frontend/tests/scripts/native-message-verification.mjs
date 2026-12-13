import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  isNativeMessageId,
  nativeMessageVersionRef,
  nativeWriteId,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
} from '../../ui/util/nativeMessageVerification.ts';
import {
  hasLbryOutpointCommitment,
  lbryEvidenceCommitmentId,
  lbryOutpointCommitmentId,
  verifyLbryOutpoint,
} from '../../ui/util/lbryCommitment.ts';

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
assert.equal(
  hasLbryOutpointCommitment(
    {
      commitments: {
        [messageId]: {
          'commitment-device': 'lbry@1.0',
          'native-id': `${'b'.repeat(64)}00000000`,
          'native-id-type': 'outpoint',
        },
      },
    },
    messageId
  ),
  true
);
assert.equal(hasLbryOutpointCommitment({ commitments: {} }, messageId), false);
assert.equal(
  lbryEvidenceCommitmentId(
    {
      commitments: {
        [messageId]: {
          'commitment-device': 'lbry@1.0',
          'native-id-type': 'outpoint',
          evidence: 'channel',
        },
      },
    },
    'channel'
  ),
  messageId
);
assert.equal(
  lbryEvidenceCommitmentId(
    {
      commitments: {
        [messageId]: {
          'commitment-device': 'lbry@1.0',
          'native-id-type': 'outpoint',
          evidence: 'claim',
        },
      },
    },
    'channel'
  ),
  null
);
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

// The ID a v0.11.1 node serves this claim output under.
assert.equal(
  await lbryOutpointCommitmentId('3b5a057dfad128657c858125f430821c3b2e908ec0e42a1e2abe5a4720fa4815', 0),
  'FPMHvXDpjRgTr8Mvx22MPWljZtKhdH2cigPst1FrKSE'
);
assert.equal(await lbryOutpointCommitmentId('3b5a', 0), null);

// A positive response cannot rescue an empty proof, a different outpoint,
// or transaction bytes that fail the browser's own digest check.
const txid = '58636c3ec08c12d55aedda056d602d5bcca72d8df6a69b519b72d32dc2428b4f';
const id = await lbryOutpointCommitmentId(txid, 0);
const proof = {
  'commitment-device': 'lbry@1.0',
  'native-id-type': 'outpoint',
  'native-id': txid + '00000000',
  evidence: 'claim',
  committed: ['txid', 'nout', 'raw-transaction'],
};
const output = { txid, nout: 0, 'raw-transaction': 'YWJj' };
const candidate = { ...output, commitments: { [id]: proof }, extra: 'uncommitted' };
for (const change of [{ commitments: {} }, { nout: 1 }, { 'raw-transaction': 'YWJk' }]) {
  assert.equal(await verifyLbryOutpoint({ ...candidate, ...change }, id, assert.fail), null);
}
let replayed;
assert.equal(
  await verifyLbryOutpoint(candidate, id, async (request) => {
    replayed = request;
    return false;
  }),
  null
);
assert.deepEqual(replayed, { 'outpoint-id': id, output, proof });

const referenceA = nativeMessageVersionRef();
const referenceB = nativeMessageVersionRef();
assert.ok(referenceA.length >= 32);
assert.notEqual(referenceA, referenceB);

console.log('native message verification tests passed');
