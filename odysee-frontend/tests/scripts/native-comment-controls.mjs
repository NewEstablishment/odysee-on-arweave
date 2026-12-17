import assert from 'node:assert/strict';

import {
  NATIVE_COMMENT_BLOCKS_REFERENCE_TYPE,
  NATIVE_COMMENT_CONTROLS_REFERENCE_TYPE,
  emptyNativeCommentControls,
  isNativeCommentBlockActive,
  nativeCommentBlocksItem,
  nativeCommentBlocksReferenceKeys,
  nativeCommentControlsItem,
  nativeCommentControlsReferenceKeys,
  normalizeNativeCommentBlocks,
  normalizeNativeCommentControls,
  projectNativeCommentControlState,
  sameNativeCommentBlocks,
  withNativeCommentBlock,
  withNativeCommentControl,
} from '../../ui/util/nativeCommentControls.ts';
import { normalizeReferenceMessage, referenceInitMessage } from '../../ui/util/nativeReferences.ts';

const id = (letter) => letter.repeat(43);
const target = id('t');
const owner = id('o');
const commentA = id('a');
const commentB = id('b');
const author = id('u');
const verified = (item) => ({ ...item, data: item.body, body: undefined });

// One reference per content for hide, pin and heart; one per owner for blocks.
const keys = nativeCommentControlsReferenceKeys(target);
assert.deepEqual(keys, { 'reference-type': NATIVE_COMMENT_CONTROLS_REFERENCE_TYPE, target });
assert.deepEqual(nativeCommentBlocksReferenceKeys(owner), {
  'reference-type': NATIVE_COMMENT_BLOCKS_REFERENCE_TYPE,
  'content-owner': owner,
});
const init = normalizeReferenceMessage(referenceInitMessage(id('i'), 100, keys), id('r'), owner);
assert.equal(init.payload.target, target);

// Hide, pin and heart, then undo, each a new list.
let controls = emptyNativeCommentControls();
controls = withNativeCommentControl(controls, 'pinned', commentA, true);
controls = withNativeCommentControl(controls, 'hearted', commentA, true);
controls = withNativeCommentControl(controls, 'hidden', commentB, true);
controls = withNativeCommentControl(controls, 'pinned', commentA, true);
assert.deepEqual(controls, { hidden: [commentB], pinned: [commentA], hearted: [commentA] });
const item = nativeCommentControlsItem(target, controls);
assert.deepEqual(normalizeNativeCommentControls(verified(item), target), controls);
assert.equal(normalizeNativeCommentControls(verified(item), id('x')), null, 'another content’s list');
assert.equal(
  normalizeNativeCommentControls({ ...item, body: JSON.stringify({ pinned: ['short'] }) }, target),
  null,
  'every listed comment is a message ID'
);
assert.deepEqual(normalizeNativeCommentControls({ ...item, body: '{}' }, target), emptyNativeCommentControls());
assert.deepEqual(withNativeCommentControl(controls, 'hidden', commentB, false).hidden, []);

const top = { comment_id: commentA, channel_id: author };
assert.deepEqual(projectNativeCommentControlState(top, controls, []), {
  hidden: false,
  blocked: false,
  is_pinned: true,
  creator_liked: true,
});
assert.equal(
  projectNativeCommentControlState({ ...top, parent_id: commentB }, controls, []).is_pinned,
  false,
  'only top-level comments pin'
);
assert.deepEqual(projectNativeCommentControlState({ comment_id: commentB, channel_id: author }, controls, []), {
  hidden: true,
  blocked: false,
  is_pinned: false,
  creator_liked: false,
});

// Blocks: per channel, each until an optional time in seconds.
const block = { channel: author, name: '@author', expires_at: 2000 };
const blocks = withNativeCommentBlock([], author, block);
const blocksItem = nativeCommentBlocksItem(owner, blocks);
assert.deepEqual(normalizeNativeCommentBlocks(verified(blocksItem), owner), blocks);
assert.equal(normalizeNativeCommentBlocks(verified(blocksItem), id('x')), null, 'another owner’s list');
assert.equal(
  normalizeNativeCommentBlocks({ ...blocksItem, body: JSON.stringify([{ channel: 'x', name: 'y' }]) }, owner),
  null
);
assert.equal(isNativeCommentBlockActive(block, 1_999_000), true);
assert.equal(isNativeCommentBlockActive(block, 2_000_000), false);
assert.equal(isNativeCommentBlockActive({ channel: author, name: '@author' }, Date.now()), true);
const blockedState = projectNativeCommentControlState(top, controls, blocks, 1_000_000);
assert.equal(blockedState.blocked, true);
assert.equal(blockedState.is_pinned, false, 'a blocked author’s comment does not pin');
assert.deepEqual(withNativeCommentBlock(blocks, author, null), []);
const other = { channel: id('v'), name: '@other' };
assert.ok(sameNativeCommentBlocks([block, other], [other, block]));
assert.ok(!sameNativeCommentBlocks([block], [{ ...block, expires_at: 3000 }]));

console.log('native comment control tests passed');
