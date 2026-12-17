import * as stock from './stock-writes.mjs';
import assert from 'node:assert/strict';

import {
  nativeReactionItem,
  nativeReactionReferenceKeys,
  normalizeNativeReaction,
  projectNativeReactions,
} from '../../ui/util/nativeReactions.ts';
import { nextReferenceTimestamp, referenceInitMessage, referenceSetMessage } from '../../ui/util/nativeReferences.ts';

const nodeBase = String(process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18801').replace(/\/+$/, '');
const write = stock.writeMessage.bind(null, nodeBase);
const committer = stock.committer.bind(null, nodeBase);
const head = (init) => stock.referenceHead(nodeBase, init);

// The target is a channel, so that it is a real message ID.
const profileA = await stock.writeChannel(nodeBase, `reaction-a-${Date.now()}`);
const ownerA = await committer(profileA.id);
const target = profileA.id;
const keys = nativeReactionReferenceKeys(target, 'content');

// A's like: the item, then an init that names it and carries the keys.
const likeA = await write(nativeReactionItem(target, 'content', 'like'), profileA.cookie);
const referenceA = await write(referenceInitMessage(likeA.id, Date.now(), keys), profileA.cookie);
const initA = await stock.referenceMessage(nodeBase, referenceA.id);
assert.ok(initA?.is_init);
assert.equal(initA.owner, ownerA);
assert.equal((await head(initA)).reference_value, likeA.id);

// Then a dislike and a clear: each a new item and a set.
const dislikeA = await write(nativeReactionItem(target, 'content', 'dislike'), profileA.cookie);
const switchA = await write(
  referenceSetMessage(initA.id, dislikeA.id, nextReferenceTimestamp(await head(initA))),
  profileA.cookie
);
assert.equal((await head(initA)).id, switchA.id);
const clearItemA = await write(nativeReactionItem(target, 'content', 'none'), profileA.cookie);
const clearA = await write(
  referenceSetMessage(initA.id, clearItemA.id, nextReferenceTimestamp(await head(initA))),
  profileA.cookie
);
assert.equal((await head(initA)).id, clearA.id);

// B likes. B's set on A's reference and B's init naming A's old like are
// both ignored.
const profileB = await stock.writeChannel(nodeBase, `reaction-b-${Date.now()}`);
const ownerB = await committer(profileB.id);
const likeB = await write(nativeReactionItem(target, 'content', 'like'), profileB.cookie);
const referenceB = await write(referenceInitMessage(likeB.id, Date.now(), keys), profileB.cookie);
const forgedSet = await write(referenceSetMessage(initA.id, likeB.id, Date.now() + 60_000), profileB.cookie);
assert.equal(await committer(forgedSet.id), ownerB);
assert.equal((await head(initA)).id, clearA.id);
const replay = await write(referenceInitMessage(likeA.id, Date.now() + 60_000, keys), profileB.cookie);

// The page's read: each reactor's current state, counted.
const states = await stock.referenceStates(nodeBase, keys);
assert.deepEqual([...states.keys()].sort(), [ownerA, ownerB].sort());
assert.equal(states.get(ownerA).init.id, referenceA.id);
assert.equal(states.get(ownerB).init.id, referenceB.id, 'a replayed item signed by another is not B’s state');
const reactions = [...states.values()].map(({ init, item }) => normalizeNativeReaction(item, init.owner, keys));
assert.deepEqual(
  reactions.map((reaction) => [reaction.owner, reaction.reaction]).sort(),
  [
    [ownerA, 'none'],
    [ownerB, 'like'],
  ].sort()
);
const projection = projectNativeReactions(reactions, ownerA);
assert.deepEqual(projection.my_reactions, {});
assert.deepEqual(projection.others_reactions, { [target]: { like: 1, dislike: 0 } });

console.log(
  JSON.stringify({
    target,
    owner_a: ownerA,
    owner_b: ownerB,
    reference_a: referenceA.id,
    like_item: likeA.id,
    dislike_set: switchA.id,
    clear_set: clearA.id,
    reference_b: referenceB.id,
    forged_set_ignored: forgedSet.id,
    replayed_init_ignored: replay.id,
  })
);
