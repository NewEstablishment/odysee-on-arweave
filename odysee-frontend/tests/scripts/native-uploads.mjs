import assert from 'node:assert/strict';
import {
  nextReferenceTimestamp,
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

const id = (letter) => letter.repeat(43);
const authority = id('a');
const imposter = id('i');
const init = normalizeReferenceMessage(referenceInitMessage(id('v'), 1000), id('r'), authority);
assert.ok(init?.is_init);
assert.equal(init.reference_id, id('r'));
assert.equal(referenceAuthority(init), authority);
assert.equal(
  referenceAuthority(
    normalizeReferenceMessage({ ...referenceInitMessage(id('v'), 1), authority: imposter }, id('r'), authority)
  ),
  imposter,
  'an init can name another authority'
);
assert.equal(
  normalizeReferenceMessage({ ...referenceInitMessage(id('v'), 1), device: 'other@1.0' }, id('r'), authority),
  null
);

// The device's cases (dev_reference.erl): candidates in discovery order, each
// `[id, reported timestamp, signer, committed timestamp, reference]`.
function scenario(entries) {
  const messages = new Map(
    entries.map(([key, , signer = authority, timestamp, reference = id('r')]) => [
      key,
      normalizeReferenceMessage(referenceSetMessage(reference, id(key.slice(0, 1)), timestamp), key, signer),
    ])
  );
  const loads = [];
  const candidates = entries.map(([key, reported]) => ({ id: key, timestamp: reported }));
  return {
    candidates,
    loads,
    load: async (key) => {
      loads.push(key);
      return messages.get(key) || null;
    },
  };
}
const set = (key, timestamp, signer, reference) => [key, BigInt(timestamp), signer, timestamp, reference];

{
  // newest_set_is_the_only_one_loaded_test
  const { candidates, loads, load } = scenario([1, 2, 3, 4, 5].map((ts) => set(id(String(ts)), ts)));
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('5'));
  assert.deepEqual(loads, [id('5')]);
}
{
  // invalid_newer_candidates_are_skipped_test
  const { candidates, loads, load } = scenario([
    set(id('b'), 2),
    set(id('c'), 9, imposter),
    set(id('d'), 8, authority, id('o')),
    [id('e'), 7n],
  ]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('b'));
  assert.equal(loads.length, 4);
}
{
  // newest_timestamp_wins_over_block_order_test: a loaded candidate ranks by
  // its own committed timestamp, not the one discovery reports.
  const { candidates, loads, load } = scenario([set(id('n'), 5), set(id('o'), 3), [id('x'), 50n, authority, 4]]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('n'));
  assert.deepEqual(loads, [id('x'), id('n')]);
}
{
  // equal_timestamps_earliest_valid_wins_test
  const { candidates, loads, load } = scenario([set(id('i'), 4, imposter), set(id('s'), 4), set(id('t'), 4)]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('s'));
  assert.deepEqual(loads, [id('i'), id('s')]);
}
{
  // Ties go to discovery order, not to ID order.
  const { candidates, load } = scenario([set(id('z'), 4), set(id('b'), 4)]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('z'));
}
{
  // An unknown reported timestamp ranks above every integer.
  const { candidates, loads, load } = scenario([set(id('n'), 5), [id('u'), Infinity, authority, 6]]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('u'));
  assert.deepEqual(loads, [id('u')]);
}
{
  // The init's timestamp is not a bound; a set needs a positive integer one.
  const { candidates, load } = scenario([set(id('l'), 1), set(id('z'), 0)]);
  assert.equal((await selectReferenceSet(init, candidates, load))?.id, id('l'));
  const zero = scenario([set(id('z'), 0), set(id('m'), -1)]);
  assert.equal(await selectReferenceSet(init, zero.candidates, zero.load), null);
}
assert.equal(nextReferenceTimestamp(init, 5), 1001);
assert.equal(nextReferenceTimestamp(init, 5000), 5000);

// `edges_to_candidates/2`, `tag_timestamp/2` and `last_cursor/2`.
const edge = (key, tags, cursor = key) => ({ node: { id: key, block: null, tags }, cursor });
const page = referenceQueryPage({
  data: {
    transactions: {
      pageInfo: { hasNextPage: true },
      edges: [
        edge(id('a'), [{ name: 'timestamp', value: '7' }]),
        edge(id('b'), []),
        edge(id('c'), [
          { name: 'timestamp', value: '1' },
          { name: 'timestamp', value: '2' },
        ]),
        edge(id('d'), [{ name: 'timestamp', value: 'soon' }], 'next'),
      ],
    },
  },
});
assert.deepEqual(page, {
  candidates: [
    { id: id('a'), timestamp: 7n },
    { id: id('b'), timestamp: Infinity },
    { id: id('c'), timestamp: Infinity },
    { id: id('d'), timestamp: Infinity },
  ],
  next: 'next',
});
assert.deepEqual(referenceQueryPage({ data: { transactions: { pageInfo: { hasNextPage: false }, edges: [] } } }), {
  candidates: [],
});
assert.throws(() => referenceQueryPage({ errors: [] }), /Invalid reference query answer/);
const query = referenceSetsQuery(authority, id('r'));
assert.ok(query.includes(`owners: ["${authority}"]`));
assert.ok(query.includes(`tags: [{ name: "reference-id" values: ["${id('r')}"] }]`));
assert.ok(query.includes('sort: HEIGHT_ASC'));
assert.ok(!query.includes('device'));
assert.throws(() => referenceSetsQuery('"]) { x }', id('r')), /Invalid reference query/);

// Upload items: ANS-110 tags for the metadata, the playlist or a byte item as content.
const source = {
  name: 'movie',
  filename: 'movie.mp4',
  media_type: 'video/mp4',
  size: '256',
  channel_id: id('c'),
  channel_name: 'creator',
  video_duration: 3,
};
const playlist = '#EXTM3U\n#EXT-X-ENDLIST\n';
const item = nativeUploadItem(
  source,
  { playlist },
  { title: 'Original', description: 'Short', tags: ['News', 'news', 'a.b c'], languages: ['fr'] }
);
assert.equal(item.title, 'Original');
assert.equal(item.type, 'video');
assert.equal(item.description, 'Short');
assert.equal(item['content-type'], 'application/vnd.apple.mpegurl');
assert.equal(item.body, playlist);
assert.equal(item.media, 'video');
assert.equal(item.nsfw, 0);
assert.deepEqual(
  Object.keys(item).filter((key) => key.startsWith('Topic:')),
  ['Topic:News', 'Topic:a%2Eb%20c'],
  'one topic per case-insensitive tag, escaped for the singleton parser'
);
assert.deepEqual(
  Object.entries(item).filter(([key]) => key.startsWith('Language:')),
  [['Language:fr', 'fr']],
  'one key per language, as for topics'
);
assert.equal(item.languages, undefined, 'no list is signed as JSON text');
// The verified form: lowercase tag names, JSON lists, the body as data.
const verified = (message) =>
  Object.fromEntries(
    Object.entries(message).map(([key, value]) => [
      key === 'body' ? 'data' : key.toLowerCase(),
      Array.isArray(value) ? JSON.stringify(value) : value,
    ])
  );
const upload = normalizeNativeUpload(verified(item));
assert.deepEqual(upload.content, { playlist });
assert.deepEqual(upload.metadata.tags, ['News', 'a.b c']);
assert.deepEqual(upload.metadata.languages, ['fr']);
const bilingual = nativeUploadItem(source, { playlist }, { title: 'Both', languages: ['fr', 'en', 'FR'] });
assert.deepEqual(normalizeNativeUpload(verified(bilingual)).metadata.languages, ['fr', 'en']);
assert.equal(upload.source.channel_id, id('c'));
const edit = nativeUploadItem(upload.source, upload.content, { ...upload.metadata, title: 'Edited', tags: ['nsfw'] });
assert.equal(edit.body, playlist, 'an edit keeps the content');
assert.equal(edit.title, 'Edited');
assert.equal(edit.nsfw, 1);
assert.equal(edit['channel-id'], id('c'));

const bytes = { data_id: id('d') };
const file = nativeUploadItem({ ...source, media_type: 'image/png' }, bytes, { title: 'Picture' });
assert.equal(file.type, 'image');
assert.equal(file['streaming-url'], undefined, 'a file item names its bytes by ID, not by a node path');
assert.deepEqual(normalizeNativeUpload(verified(file)).content, bytes);
assert.deepEqual(
  normalizeNativeUpload(verified({ ...file, 'streaming-url': 'https://elsewhere.example/x' })).content,
  bytes,
  'a file item reads only its own byte item'
);
assert.equal(normalizeNativeUpload(verified({ ...item, body: 'not a playlist' })), null);
assert.throws(() => nativeUploadItem(source, { playlist }, { title: 'x'.repeat(151) }), /1 to 150/);
assert.throws(
  () => nativeUploadItem(source, { playlist }, { title: 'Long', description: 'd'.repeat(301) }),
  /own item/
);
const long = nativeUploadItem(source, { playlist }, { title: 'Long', description: 'd'.repeat(301) }, id('t'));
assert.equal(long.description.length, 300);
assert.equal(normalizeNativeUpload(verified(long)).description_id, id('t'));

assert.equal(normalizeNativeUpload(referenceTombstone(id('r'))), null, 'a tombstone is no upload');

console.log('native upload reference tests passed');
