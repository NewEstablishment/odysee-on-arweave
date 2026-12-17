// Read-only comparison. Run with HYPERBEAM_BASE_URL and node --experimental-strip-types.
import { isDeepStrictEqual } from 'node:util';
import { DataItem } from 'warp-arbundles';
import { committerAddress, verifyNativeMessage } from '../../ui/util/nativeMessageVerification.ts';
import { isMessageLink } from '../../ui/util/nativeWrite.mjs';

const node = process.env.HYPERBEAM_BASE_URL?.replace(/\/+$/, '');
if (!node) throw new Error('Set HYPERBEAM_BASE_URL to the node to check');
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

function queryPaths(value) {
  if (Array.isArray(value)) return value.map(String);
  if (value?.paths) return queryPaths(value.paths);
  return Object.keys(value || {})
    .filter((key) => /^[1-9]\d*$/.test(key))
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => String(value[key]));
}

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
  return (counts[kind] ??= { listed: 0, signed: 0, equal: 0, refusedForLink: 0 });
}

for (const [kind, selectors] of Object.entries(queries)) {
  if (kind === 'comment-control') {
    for (const control of ['visibility', 'pin', 'creator-like', 'block']) count('comment-' + control);
  } else count(kind);
  if (kind === 'upload' || kind === 'comment') {
    count(kind + '-edit');
    count(kind + '-delete');
  }
  if (kind.endsWith('-reference')) count(kind + '-set');
  for (const id of await list(selectors)) {
    let row;
    try {
      const json = await read(id, 'application/json');
      if (kind === 'hls-piece' && !json['hls-key']) continue;
      if (kind === 'comment-control') row = count('comment-' + json.control);
      else if ((kind === 'upload' || kind === 'comment') && json['revision-of'])
        row = count(kind + '-' + json.operation);
      else if (kind.endsWith('-reference') && json['reference-id']) row = count(kind + '-set');
      else row = count(kind);
      row.listed++;
      const bytes = await read(id, 'application/ans104');
      const item = new DataItem(Buffer.from(bytes));
      if ((await item.id) !== id || !(await item.isValid())) throw new Error('Wrong ID or invalid signature');
      const verified = await verifyNativeMessage(id, { loadItem: async () => bytes });
      if (!verified) {
        const tags = item.tags;
        const links = tags.filter(({ value }) => isMessageLink(value)).map(({ name }) => name);
        if (isMessageLink(item.rawData.toString()))
          links.push(tags.find(({ name }) => name.toLowerCase() === 'ao-data-key')?.value || 'data');
        if (!links.length) throw new Error('Page rejected item');
        console.log(id, 'refused for link in', links.join(', '));
        row.refusedForLink++;
        continue;
      }
      row.signed++;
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
      if (!row) count(kind).listed++;
      console.error(kind, id, error.message);
    }
  }
}
console.table(counts);
console.log('JSON additions', additions);
if (Object.values(counts).some((row) => row.listed !== row.equal + row.refusedForLink)) process.exitCode = 1;
