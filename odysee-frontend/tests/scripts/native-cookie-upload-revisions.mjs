import { verifiedRecord, writeMessage } from './stock-writes.mjs';
import assert from 'node:assert/strict';
import { normalizeNativeUploadRevision, nativeUploadRevisionMessage } from '../../ui/util/nativeUploadRevisions.ts';
import { hyperbeamSearchRequest, SEARCH_HEADERS, SEARCH_PATH } from '../../ui/util/hyperbeamSearch.ts';
import { committerAddress } from '../../ui/util/nativeMessageVerification.ts';

const node = process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18811';
const write = writeMessage.bind(null, node);
async function readUpload(id) {
  const payload = await verifiedRecord(node, id);
  assert.ok(payload);
  const owner = committerAddress(payload.commitments[id].committer);
  assert.ok(owner);
  const upload = normalizeNativeUploadRevision(payload, id, owner);
  assert.ok(upload);
  return upload;
}

async function search(q) {
  const response = await fetch(node + SEARCH_PATH, {
    method: 'POST',
    headers: SEARCH_HEADERS,
    body: JSON.stringify(hyperbeamSearchRequest(q, { video: true, nsfw: false })),
  });
  assert.equal(response.ok, true);
  const { ids } = await response.json();
  assert.ok(Array.isArray(ids));
  return ids;
}
const slug = `uploadtest${Date.now()}`;
const raw = await write({ body: 'immutable media bytes', 'content-type': 'text/plain' });
const rootPayload = {
  schema: 'odysee-upload@1.0',
  type: 'upload',
  name: slug,
  title: `${slug}original`,
  description: 'clear me',
  'content-type': 'video/mp4',
  media: 'video',
  nsfw: 0,
  'data-id': raw.id,
  timestamp: 100,
};
const rootWrite = await write(rootPayload, raw.cookie);
const root = await readUpload(rootWrite.id);
assert.deepEqual(await search(rootPayload.title), [rootWrite.id]);
const editPayload = nativeUploadRevisionMessage(
  root,
  root,
  { title: `${slug}renamed`, description: '', tags: ['test-tag'], languages: ['fr'] },
  'edit'
);
const editWrite = await write(editPayload, raw.cookie);
const edit = await readUpload(editWrite.id);
assert.equal(edit.description, '');
assert.deepEqual(edit.tags, ['test-tag']);
assert.deepEqual(edit.languages, ['fr']);
assert.deepEqual(await search(`${slug}renamed`), [editWrite.id]);
assert.deepEqual(await search(rootPayload.title), []);
const foreign = await write(nativeUploadRevisionMessage(root, edit, {}, 'delete'));
assert.notEqual((await readUpload(foreign.id)).hyperbeam_owner, root.hyperbeam_owner);
assert.deepEqual(await search(`${slug}renamed`), [editWrite.id], 'foreign deletion cannot hide a result');
assert.equal((await readUpload(rootWrite.id)).title, `${slug}original`, 'exact root remains unchanged');
await write(nativeUploadRevisionMessage(root, edit, {}, 'delete'), raw.cookie);
assert.deepEqual(await search(`${slug}renamed`), []);
assert.equal((await readUpload(editWrite.id)).title, `${slug}renamed`, 'deletion does not remove exact history');
console.log(
  'live upload rename/clear, foreign delete rejection, store indexing, tombstone and immutable history passed'
);
