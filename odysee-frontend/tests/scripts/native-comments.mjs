import assert from 'node:assert/strict';
import { nativeCommentItem, normalizeNativeComment, sameNativeCommentPlace } from '../../ui/util/nativeComments.ts';
import { referenceTombstone } from '../../ui/util/nativeReferences.ts';

const id = (char) => char.repeat(43);
const comment = { target: id('v'), author: id('c'), body: 'Hello' };

// A comment item: the content it is on, the author's channel and the text.
const item = nativeCommentItem(comment);
assert.deepEqual(item, {
  schema: 'odysee-comment@1.0',
  type: 'comment',
  'claim-id': id('v'),
  author: id('c'),
  body: 'Hello',
});
const root = normalizeNativeComment(item);
assert.deepEqual(
  { target: root.target, parent_id: root.parent_id, author: root.author, body: root.body },
  { ...comment, parent_id: undefined }
);

// A reply names its parent comment's reference ID; flat fields stay signed text.
const reply = nativeCommentItem({
  ...comment,
  parent_id: id('r'),
  body: 'Reply',
  sticker: true,
  support_amount: '1.5',
  mentioned_channels: [{ claimId: id('m') }],
});
assert.equal(reply['parent-id'], id('r'));
assert.equal(reply['mentioned-channels'], JSON.stringify([{ claimId: id('m') }]));
const signedReply = normalizeNativeComment({ ...reply, sticker: 'true' });
assert.equal(signedReply.parent_id, id('r'));
assert.equal(signedReply.sticker, true);
assert.equal(signedReply.support_amount, '1.5');
assert.deepEqual(signedReply.mentioned_channels, [{ claimId: id('m') }]);
// A long body is the item's data.
const { body, ...fields } = item;
assert.equal(normalizeNativeComment({ ...fields, data: body }).body, 'Hello');

// An edit is a new item in the same place.
const edit = normalizeNativeComment(nativeCommentItem({ ...comment, body: 'Edited' }));
assert.equal(sameNativeCommentPlace(root, edit), true);
for (const moved of [{ target: id('w') }, { parent_id: id('r') }, { author: id('x') }]) {
  assert.equal(
    sameNativeCommentPlace(root, normalizeNativeComment(nativeCommentItem({ ...comment, ...moved }))),
    false
  );
}

// Anything else is no comment, including the tombstone a delete sets.
for (const payload of [
  { ...item, body: ' ' },
  { ...fields },
  { ...item, author: 'lbry://@claimed' },
  { ...item, 'parent-id': 'root' },
  { ...item, schema: 'odysee-comment@2.0' },
  { ...item, type: 'channel' },
  referenceTombstone(id('r')),
]) {
  assert.equal(normalizeNativeComment(payload), null);
}
console.log('native comment reference tests passed');
