import assert from 'node:assert/strict';

import {
  isNativeMessageId,
  nativeMessageVersionRef,
  verifiedNativeOwnerMatches,
  verifyNativeMessage,
} from '../../ui/util/nativeMessageVerification.ts';
import {
  hasLbryOutpointCommitment,
  lbryEvidenceCommitmentId,
  lbryOutpointCommitmentId,
} from '../../ui/util/lbryCommitment.ts';

const messageId = 'a'.repeat(43);
const payload = { schema: 'example@1.0', type: 'example' };
const dependencies = {
  loadPayload: async () => payload,
  verifyCommitment: async () => true,
  loadCommitter: async () => 'owner-a',
};

assert.equal(isNativeMessageId(messageId), true);
assert.equal(isNativeMessageId('short'), false);
// A claim output read through a device: its reply names the outpoint and
// carries no `lbry@1.0` commitment.
const claimOutput = { txid: '3b5a057dfad128657c858125f430821c3b2e908ec0e42a1e2abe5a4720fa4815', nout: '0' };
assert.equal(await hasLbryOutpointCommitment(claimOutput, 'FPMHvXDpjRgTr8Mvx22MPWljZtKhdH2cigPst1FrKSE'), true);
assert.equal(await hasLbryOutpointCommitment(claimOutput, messageId), false);
assert.equal(
  await hasLbryOutpointCommitment({ ...claimOutput, nout: 1 }, 'FPMHvXDpjRgTr8Mvx22MPWljZtKhdH2cigPst1FrKSE'),
  false
);
assert.equal(await hasLbryOutpointCommitment({ commitments: {} }, messageId), false);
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
assert.deepEqual(await verifyNativeMessage(`/${messageId}`, dependencies), {
  messageId,
  payload,
  owner: 'owner-a',
  committers: ['owner-a'],
});
assert.equal(await verifyNativeMessage(messageId, { ...dependencies, verifyCommitment: async () => false }), null);
assert.equal(await verifyNativeMessage(messageId, { ...dependencies, loadCommitter: async () => null }), null);
assert.equal(verifiedNativeOwnerMatches('owner-a', 'owner-a'), true);
assert.equal(verifiedNativeOwnerMatches('owner-b', 'owner-a'), false);
assert.equal(verifiedNativeOwnerMatches('owner-a', null), false);

let invalidCalled = false;
assert.equal(
  await verifyNativeMessage('not-an-id', {
    loadPayload: async () => ((invalidCalled = true), payload),
    verifyCommitment: async () => ((invalidCalled = true), true),
    loadCommitter: async () => ((invalidCalled = true), 'owner-a'),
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

const referenceA = nativeMessageVersionRef();
const referenceB = nativeMessageVersionRef();
assert.ok(referenceA.length >= 32);
assert.notEqual(referenceA, referenceB);

console.log('native message verification tests passed');
