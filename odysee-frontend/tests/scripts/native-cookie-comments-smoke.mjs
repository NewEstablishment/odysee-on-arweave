import * as stock from './stock-writes.mjs';
import assert from 'node:assert/strict';

import { NATIVE_COMMENT_SCHEMA, nativeCommentItem, normalizeNativeComment } from '../../ui/util/nativeComments.ts';
import {
  nextReferenceTimestamp,
  referenceAuthority,
  referenceInitMessage,
  referenceSetMessage,
  referenceTombstone,
} from '../../ui/util/nativeReferences.ts';

const nodeBase = String(process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18802').replace(/\/+$/, '');
const write = stock.writeMessage.bind(null, nodeBase);
const verified = stock.verified.bind(null, nodeBase);
const committer = stock.committer.bind(null, nodeBase);
const reference = (id) => stock.referenceMessage(nodeBase, id);
const head = (init) => stock.referenceHead(nodeBase, init);

// The author's channel. The comments are on the channel itself.
const channel = await stock.writeChannel(nodeBase, `comment-smoke-${Date.now()}`);
assert.ok(channel.cookie, 'the channel must use a cookie wallet');
const owner = await committer(channel.id);
assert.equal(await committer(channel.item), owner);
const target = channel.id;

// A comment is its item and a reference init. The init's ID is the comment's.
const rootItem = await write(nativeCommentItem({ target, author: channel.id, body: 'root comment' }), channel.cookie);
const root = await write(referenceInitMessage(rootItem.id, Date.now()), channel.cookie);
const init = await reference(root.id);
assert.ok(init?.is_init);
assert.equal(referenceAuthority(init), owner);
assert.equal((await head(init)).reference_value, rootItem.id);

const replyItem = await write(
  nativeCommentItem({ target, parent_id: root.id, author: channel.id, body: 'reply comment' }),
  channel.cookie
);
const reply = await write(referenceInitMessage(replyItem.id, Date.now()), channel.cookie);
assert.equal(await committer(reply.id), owner);

// An edit is a new item in the same place, then a set.
const editItem = await write(
  nativeCommentItem({ target, author: channel.id, body: 'edited root comment' }),
  channel.cookie
);
const edit = await write(referenceSetMessage(root.id, editItem.id, nextReferenceTimestamp(init)), channel.cookie);
assert.equal((await head(init)).id, edit.id);

// Another wallet's set never moves the head, however new.
const attacker = await stock.writeChannel(nodeBase, `comment-smoke-attacker-${Date.now()}`);
const forgedItem = await write(nativeCommentItem({ target, author: channel.id, body: 'forged edit' }), attacker.cookie);
const forged = await write(referenceSetMessage(root.id, forgedItem.id, Date.now() + 60_000), attacker.cookie);
assert.notEqual(await committer(forged.id), owner);
assert.equal((await head(init)).id, edit.id);

// Discovery: the stock query finds every version's item, and each item names
// its comment through the references whose value it is.
const items = await query({ schema: NATIVE_COMMENT_SCHEMA, type: 'comment', 'claim-id': target });
for (const id of [rootItem.id, replyItem.id, editItem.id, forgedItem.id]) assert.ok(items.includes(id), id);
assert.deepEqual(await query({ 'reference-value': rootItem.id }), [root.id]);
assert.deepEqual(await query({ 'reference-value': editItem.id }), [edit.id]);
assert.deepEqual(await query({ 'reference-value': replyItem.id }), [reply.id]);
for (const id of [rootItem.id, editItem.id, replyItem.id]) assert.equal(await verified(id), true);
const shown = normalizeNativeComment(await stock.verifiedRecord(nodeBase, (await head(init)).reference_value));
assert.equal(shown.body, 'edited root comment');
assert.equal(shown.target, target);
assert.equal(normalizeNativeComment(await stock.verifiedRecord(nodeBase, replyItem.id)).parent_id, root.id);

// A delete is a set to a tombstone.
const tombstone = await write(referenceTombstone(root.id), channel.cookie);
const deletion = await write(
  referenceSetMessage(root.id, tombstone.id, nextReferenceTimestamp(await head(init))),
  channel.cookie
);
const last = await head(init);
assert.equal(last.id, deletion.id);
assert.equal(normalizeNativeComment(await stock.verifiedRecord(nodeBase, last.reference_value)), null);

console.log(
  JSON.stringify({
    channel_id: channel.id,
    owner,
    comment_id: root.id,
    reply_id: reply.id,
    edit_set_id: edit.id,
    delete_set_id: deletion.id,
    forged_set_ignored: true,
  })
);

async function query(selectors) {
  const response = await fetch(`${nodeBase}/~query@1.0/only`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ ...selectors, only: Object.keys(selectors), return: 'paths' }),
  });
  const text = await response.text();
  assert.equal(response.ok, true, `query failed: ${response.status} ${text.slice(0, 500)}`);
  const payload = unwrap(parse(text));
  if (Array.isArray(payload)) return payload.map(String);
  return Object.keys(payload || {})
    .filter((key) => /^\d+$/.test(key))
    .sort((left, right) => Number(left) - Number(right))
    .map((key) => String(payload[key]).replace(/^\/+/, ''));
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function unwrap(value) {
  if (value && typeof value === 'object' && value['ao-result'] === 'body') return unwrap(value.body);
  if (value && typeof value === 'object' && value.body !== undefined && Object.keys(value).length === 1) {
    return unwrap(value.body);
  }
  return typeof value === 'string' ? parse(value) : value;
}
