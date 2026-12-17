import { verifiedRecord, writeMessage } from './stock-writes.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import {
  normalizeReferenceMessage,
  referenceAuthority,
  referenceInitMessage,
  referenceQueryPage,
  referenceSetMessage,
  referenceSetsQuery,
  referenceTombstone,
  selectReferenceSet,
} from '../../ui/util/nativeReferences.ts';
import { nativeUploadItem, normalizeNativeUpload } from '../../ui/util/nativeUploads.ts';
import { hyperbeamSearchRequest, SEARCH_HEADERS, SEARCH_PATH } from '../../ui/util/hyperbeamSearch.ts';
import { committerAddress } from '../../ui/util/nativeMessageVerification.ts';
import { hyperbeamImmutableUri } from '../../ui/util/hyperbeam-route.ts';

const node = process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18811';
const write = writeMessage.bind(null, node);
// The page's own code, loaded through its Vite configuration as on a page that the node served.
const vite = await createServer({
  root: new URL('../..', import.meta.url).pathname,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  appType: 'custom',
  logLevel: 'error',
});
globalThis.window = { location: new URL(node) };
const page = await vite.ssrLoadModule('/ui/util/hyperbeam.ts');

async function read(id) {
  const payload = await verifiedRecord(node, id);
  assert.ok(payload, 'unverified ' + id);
  return { payload, owner: committerAddress(payload.commitments[id].committer) };
}

async function reference(id) {
  const { payload, owner } = await read(id);
  return normalizeReferenceMessage(payload, id, owner);
}

async function upload(id) {
  const result = normalizeNativeUpload((await read(id)).payload);
  assert.ok(result, 'not an upload item ' + id);
  return result;
}

// The device's discovery query on the node's stock GraphQL, then its ranking.
async function candidates(init) {
  const response = await fetch(node + '/~query@1.0/graphql', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ query: referenceSetsQuery(referenceAuthority(init), init.id), variables: {} }),
  });
  assert.equal(response.ok, true);
  const page = referenceQueryPage(await response.json());
  assert.equal(page.next, undefined);
  return page.candidates;
}

async function head(init) {
  return (await selectReferenceSet(init, await candidates(init), reference)) || init;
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

// The hits the search page lists (`doSearch`): each resolves through the
// page, which leaves out untitled data, such as a request that carried an
// item to its signer and so holds the item's words.
async function listed(q) {
  const ids = await search(q);
  const uris = ids.map(hyperbeamImmutableUri);
  const claims = await page.fetchHyperbeamResolve({ urls: uris });
  return ids.filter((_, i) => !claims[uris[i]].error && !page.searchHidesClaim(claims[uris[i]], false));
}

const slug = `uploadtest${Date.now()}`;
const raw = await write({ body: 'immutable media bytes', 'content-type': 'text/plain' });
const source = { name: slug, media_type: 'video/mp4' };
const content = { data_id: raw.id };
const first = await write(
  nativeUploadItem(source, content, { title: `${slug}original`, description: 'clear me' }),
  raw.cookie
);
const created = await write(referenceInitMessage(first.id, 1000), raw.cookie);
const init = await reference(created.id);
assert.ok(init?.is_init);
assert.equal(referenceAuthority(init), (await read(first.id)).owner);
assert.equal((await head(init)).reference_value, first.id);
assert.ok((await search(`${slug}original`)).includes(first.id));
assert.deepEqual(await listed(`${slug}original`), [first.id]);

const second = await write(
  nativeUploadItem(source, content, {
    title: `${slug}renamed`,
    description: '',
    tags: ['test-tag'],
    languages: ['fr'],
  }),
  raw.cookie
);
const edit = await write(referenceSetMessage(init.id, second.id, 2000), raw.cookie);
assert.equal((await head(init)).id, edit.id);
const renamed = await upload(second.id);
assert.equal(renamed.metadata.description, '');
assert.deepEqual(renamed.metadata.tags, ['test-tag']);
assert.deepEqual(renamed.metadata.languages, ['fr']);
assert.deepEqual(renamed.content, content);
// Every version is a search hit. The page shows each as the reference's head.
assert.ok((await search(`${slug}renamed`)).includes(second.id));
assert.deepEqual(await listed(`${slug}renamed`), [second.id]);
assert.ok((await search(`${slug}original`)).includes(first.id));
assert.deepEqual(await listed(`${slug}original`), [first.id]);

const foreign = await write(referenceSetMessage(init.id, first.id, 3000));
assert.notEqual((await reference(foreign.id)).owner, referenceAuthority(init));
assert.equal((await head(init)).id, edit.id, 'a set by another signer cannot move the head');

// Of equal timestamps the device takes the earliest in discovery order.
const tie = await write(referenceSetMessage(init.id, first.id, 2000), raw.cookie);
const order = (await candidates(init)).map((candidate) => candidate.id);
assert.deepEqual([...order].sort(), [edit.id, tie.id].sort());
assert.equal((await head(init)).id, order[0]);

const tombstone = await write(referenceTombstone(init.id), raw.cookie);
const deleted = await write(referenceSetMessage(init.id, tombstone.id, 4000), raw.cookie);
const last = await head(init);
assert.equal(last.id, deleted.id);
const ended = (await read(last.reference_value)).payload;
assert.equal(ended.state, 'deleted');
assert.equal(ended['reference-id'], init.id);
assert.equal((await upload(second.id)).metadata.title, `${slug}renamed`, 'deletion does not remove exact history');
await vite.close();
console.log(
  'live upload item, reference init, edit set, foreign set, timestamp tie, tombstone and exact history passed'
);
