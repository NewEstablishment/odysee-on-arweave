// Read-only comparison against the local candidate. Run with node --experimental-strip-types.
import { isDeepStrictEqual } from 'node:util';
import { DataItem } from 'warp-arbundles';
import { queryPaths } from '../scripts/native-upload-search.mjs';
import { committerAddress, verifyNativeMessage } from '../ui/util/nativeMessageVerification.ts';

const node = 'http://127.0.0.1:19523';
const schemas = [
  'upload',
  'profile-revision',
  'comment',
  'comment-control',
  'reaction',
  'subscription',
  'playlist',
  'private-playlist',
  'playlist-deletion',
  'preferences',
  'notification-receipt',
];
const queries = {
  ...Object.fromEntries(schemas.map((kind) => [kind, { schema: `odysee-${kind}@1.0` }])),
  channel: { type: 'channel' },
  'playlist-reference': { 'reference-type': 'odysee-playlist' },
  'preference-reference': { 'reference-type': 'odysee-preferences' },
  'hls-playlist': { 'content-type': 'application/vnd.apple.mpegurl' },
  'hls-piece': { 'content-type': 'video/mp4' },
};

async function list(selectors) {
  const response = await fetch(node + '/~query@1.0/only', {
    method: 'POST',
    redirect: 'error',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      ...selectors,
      only: Object.keys(selectors),
      return: 'paths',
      'cache-control': ['no-store', 'no-cache'],
    }),
  });
  const result = await response.json();
  if (response.status === 404 && result.body === 'not_found') return [];
  if (!response.ok) throw new Error(`Query failed (${response.status})`);
  return new Set(queryPaths(result));
}

async function read(id, accept) {
  const path = '/~cache@1.0/read?read=' + encodeURIComponent(id);
  const response = await fetch(node + path + (accept === 'application/json' ? '&accept-bundle=true' : ''), {
    redirect: 'error',
    headers: { accept },
  });
  if (!response.ok) throw new Error(`${accept} read failed (${response.status})`);
  return accept === 'application/json' ? response.json() : response.arrayBuffer();
}

const counts = {};
const additions = {};
function count(kind) {
  return (counts[kind] ??= { listed: 0, signed: 0, equal: 0 });
}

for (const [kind, selectors] of Object.entries(queries)) {
  count(kind);
  if (kind === 'upload') count('upload-revision');
  if (kind.endsWith('-reference')) count(kind + '-set');
  for (const id of await list(selectors)) {
    let row = count(kind);
    row.listed++;
    try {
      const json = await read(id, 'application/json');
      if (kind === 'hls-piece' && !json['hls-key']) {
        row.listed--;
        continue;
      }
      if ((kind === 'upload' && json['revision-of']) || (kind.endsWith('-reference') && json['reference-id'])) {
        row.listed--;
        row = count(kind === 'upload' ? 'upload-revision' : kind + '-set');
        row.listed++;
      }
      const bytes = await read(id, 'application/ans104');
      const item = new DataItem(Buffer.from(bytes));
      if ((await item.id) !== id || !(await item.isValid())) throw new Error('Wrong ID or invalid signature');
      row.signed++;
      const verified = await verifyNativeMessage(id, { loadItem: async () => bytes, loadPayload: async () => json });
      if (!verified) throw new Error('Page rejected item or linked fields');
      const { commitments, hashpath, ...expected } = json;
      for (const field of ['commitments', 'hashpath']) {
        if (Object.hasOwn(json, field)) additions[field] = (additions[field] || 0) + 1;
      }
      const actual = verified.payload;
      if (kind === 'hls-piece' && expected['ao-types'] === 'binary=("data")') {
        delete expected['ao-types'];
        actual.data = Buffer.from(actual.data).toString('base64url');
        additions['binary data hint'] = (additions['binary data hint'] || 0) + 1;
      }
      const owner = committerAddress(commitments?.[id]?.committer || '');
      let equal = true;
      for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
        if (isDeepStrictEqual(expected[key], actual[key])) continue;
        console.error(id, key, { json: expected[key], signed: actual[key] });
        equal = false;
      }
      if (owner !== verified.owner) {
        console.error(id, 'committer', { json: owner, signed: verified.owner });
        equal = false;
      }
      if (equal) row.equal++;
    } catch (error) {
      console.error(kind, id, error.message);
    }
  }
}
console.table(counts);
console.log('JSON additions', additions);
if (Object.values(counts).some((row) => row.listed !== row.equal)) process.exitCode = 1;
