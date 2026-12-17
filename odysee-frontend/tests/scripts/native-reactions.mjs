import assert from 'node:assert/strict';

import {
  NATIVE_REACTION_REFERENCE_TYPE,
  nativeReactionItem,
  nativeReactionReferenceKeys,
  nextNativeReaction,
  normalizeNativeReaction,
  projectNativeReactions,
} from '../../ui/util/nativeReactions.ts';
import {
  newerReference,
  normalizeReferenceMessage,
  referenceInitMessage,
  referenceSetMessage,
  selectReferenceSet,
} from '../../ui/util/nativeReferences.ts';

const id = (letter) => letter.repeat(43);
const target = id('t');
const ownerA = id('a');
const ownerB = id('b');
const keys = nativeReactionReferenceKeys(target, 'content');

// A reaction is a stock reference: the init names the first reaction item and
// carries the keys `~query@1.0` finds it by; a switch or a clear is a set.
assert.deepEqual(keys, { 'reference-type': NATIVE_REACTION_REFERENCE_TYPE, target, subject: 'content' });
const init = normalizeReferenceMessage(referenceInitMessage(id('l'), 100, keys), id('r'), ownerA);
assert.ok(init?.is_init);
assert.equal(init.payload.target, target);
assert.equal(init.payload.subject, 'content');
assert.equal(init.payload['reference-type'], NATIVE_REACTION_REFERENCE_TYPE);
assert.equal(init.reference_value, id('l'));

const like = nativeReactionItem(target, 'content', 'like');
assert.deepEqual(normalizeNativeReaction(like, ownerA, keys), {
  target,
  subject: 'content',
  reaction: 'like',
  owner: ownerA,
});
assert.equal(normalizeNativeReaction({ ...like, reaction: 'love' }, ownerA, keys), null);
assert.equal(normalizeNativeReaction({ ...like, schema: 'other@1.0' }, ownerA, keys), null);
assert.equal(
  normalizeNativeReaction(nativeReactionItem(id('o'), 'content', 'like'), ownerA, keys),
  null,
  'an item on another target is not this reference’s state'
);
assert.equal(
  normalizeNativeReaction(nativeReactionItem(target, 'comment', 'like'), ownerA, keys),
  null,
  'an item on the other subject is not this reference’s state'
);
assert.equal(normalizeNativeReaction(nativeReactionItem(target, 'content', 'none'), ownerA, keys).reaction, 'none');

// Like, then dislike, then clear: the head is the newest set by the reactor.
const messages = new Map([
  [id('1'), normalizeReferenceMessage(referenceSetMessage(init.id, id('d'), 200), id('1'), ownerA)],
  [id('2'), normalizeReferenceMessage(referenceSetMessage(init.id, id('n'), 300), id('2'), ownerA)],
  [id('3'), normalizeReferenceMessage(referenceSetMessage(init.id, id('x'), 400), id('3'), ownerB)],
]);
const candidates = [
  { id: id('1'), timestamp: 200n },
  { id: id('2'), timestamp: 300n },
  { id: id('3'), timestamp: 400n },
];
const head = await selectReferenceSet(init, candidates, async (key) => messages.get(key) || null);
assert.equal(head.reference_value, id('n'), 'another signer’s set does not move the reaction');

// Transitions as the reaction buttons drive them.
assert.equal(nextNativeReaction('none', 'like', {}), 'like');
assert.equal(nextNativeReaction('like', 'dislike', {}), 'dislike');
assert.equal(nextNativeReaction('dislike', 'dislike', { remove: true }), 'none');
assert.equal(nextNativeReaction('like', 'dislike', { remove: true }), 'like');
assert.equal(nextNativeReaction('like', 'like', { toggle: true }), 'none');
assert.equal(nextNativeReaction('dislike', 'like', { toggle: true }), 'like');

// Counts take each committer's current state; a clear counts for nothing.
assert.deepEqual(
  projectNativeReactions(
    [
      { target, subject: 'content', reaction: 'dislike', owner: ownerA },
      { target, subject: 'content', reaction: 'like', owner: ownerB },
      { target, subject: 'content', reaction: 'none', owner: id('c') },
    ],
    ownerA
  ),
  {
    my_reactions: { [target]: { like: 0, dislike: 1 } },
    others_reactions: { [target]: { like: 1, dislike: 0 } },
  }
);
assert.deepEqual(projectNativeReactions([{ target, subject: 'content', reaction: 'none', owner: ownerA }], ownerA), {
  my_reactions: {},
  others_reactions: {},
});

// Two first reactions at once give one signer two references: the page
// follows the one with the newest head, then the lower init ID.
const state = (initId, timestamp) => ({
  init: { id: initId },
  head: { timestamp: BigInt(timestamp) },
});
assert.equal(newerReference(state(id('y'), 5), state(id('x'), 4)), true);
assert.equal(newerReference(state(id('y'), 4), state(id('x'), 4)), false);
assert.equal(newerReference(state(id('x'), 4), state(id('y'), 4)), true);

console.log('native reaction tests passed');
