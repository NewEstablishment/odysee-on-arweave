import * as stock from './stock-writes.mjs';
import assert from 'node:assert/strict';

import {
  nativeSubscriptionItem,
  nativeSubscriptionReferenceKeys,
  normalizeNativeSubscriptions,
  withNativeFollow,
  withoutNativeFollow,
} from '../../ui/util/nativeSubscriptions.ts';
import { nextReferenceTimestamp, referenceInitMessage, referenceSetMessage } from '../../ui/util/nativeReferences.ts';

const nodeBase = String(process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18801').replace(/\/+$/, '');
const write = stock.writeMessage.bind(null, nodeBase);
const committer = stock.committer.bind(null, nodeBase);
const head = (init) => stock.referenceHead(nodeBase, init);

const creator = await stock.writeChannel(nodeBase, `followed-${Date.now()}`);
const channel = {
  channel_id: creator.id,
  uri: `lbry://@followed#${creator.id}`,
  name: '@followed',
  notifications_disabled: false,
};

const profileA = await stock.writeChannel(nodeBase, `subscriber-a-${Date.now()}`);
const ownerA = await committer(profileA.id);
const keys = nativeSubscriptionReferenceKeys(profileA.id);
const read = async (id) => normalizeNativeSubscriptions(await stock.verifiedRecord(nodeBase, id), profileA.id);

// Follow with the bell: the first list, then the account's follow reference.
const followed = withNativeFollow([], channel, Date.now());
const followItem = await write(nativeSubscriptionItem(profileA.id, followed), profileA.cookie);
const reference = await write(referenceInitMessage(followItem.id, Date.now(), keys), profileA.cookie);
const init = await stock.referenceMessage(nodeBase, reference.id);
assert.equal(init.owner, ownerA);
assert.deepEqual(await read(followItem.id), followed);

// Unfollow, then re-follow with the bell off: each a new list and a set.
const unfollowItem = await write(
  nativeSubscriptionItem(profileA.id, withoutNativeFollow(followed, creator.id)),
  profileA.cookie
);
const unfollow = await write(
  referenceSetMessage(init.id, unfollowItem.id, nextReferenceTimestamp(await head(init))),
  profileA.cookie
);
assert.equal((await head(init)).id, unfollow.id);
assert.deepEqual(await read(unfollowItem.id), []);
const refollowed = withNativeFollow([], { ...channel, notifications_disabled: true }, Date.now());
const refollowItem = await write(nativeSubscriptionItem(profileA.id, refollowed), profileA.cookie);
const refollow = await write(
  referenceSetMessage(init.id, refollowItem.id, nextReferenceTimestamp(await head(init))),
  profileA.cookie
);

// Another wallet can neither move A's list nor stand in for it.
const profileB = await stock.writeChannel(nodeBase, `subscriber-b-${Date.now()}`);
const ownerB = await committer(profileB.id);
const forgedItem = await write(nativeSubscriptionItem(profileA.id, []), profileB.cookie);
const forgedSet = await write(referenceSetMessage(init.id, forgedItem.id, Date.now() + 60_000), profileB.cookie);
const forgedInit = await write(referenceInitMessage(forgedItem.id, Date.now() + 60_000, keys), profileB.cookie);
assert.equal(await committer(forgedSet.id), ownerB);
assert.equal((await head(init)).id, refollow.id);

const states = await stock.referenceStates(nodeBase, keys);
const current = states.get(ownerA);
assert.equal(current.init.id, reference.id);
assert.equal(current.head.id, refollow.id);
assert.deepEqual(normalizeNativeSubscriptions(current.item, profileA.id), refollowed);
assert.equal(refollowed[0].notifications_disabled, true);

console.log(
  JSON.stringify({
    owner_a: ownerA,
    owner_b: ownerB,
    profile_id: profileA.id,
    channel_id: creator.id,
    reference: reference.id,
    follow_item: followItem.id,
    unfollow_set: unfollow.id,
    refollow_set: refollow.id,
    forged_set_ignored: forgedSet.id,
    forged_init_not_a_owner: forgedInit.id,
  })
);
