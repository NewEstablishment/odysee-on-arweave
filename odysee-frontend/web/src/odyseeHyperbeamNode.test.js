const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { afterEach, before, beforeEach, describe, test } = require('node:test');

// The server reads a stand-in node that serves real chain transactions and
// items signed here. It must check them the way the page does.
const node = 'http://127.0.0.1:19970';
const site = 'http://127.0.0.1:19971';
process.env.ODYSEE_HYPERBEAM_NODE_API = node;
process.env.HYPERBEAM_BASE_URL = '';
process.env.URL = site;

const { ArweaveSigner, createData } = require('warp-arbundles');
const { base64UrlToBytes, txIdFromTxid } = require('../../ui/util/lbryClaim.ts');
const { nativeChannelItem } = require('../../ui/util/nativeChannels.ts');
const { committerUri } = require('../../ui/util/nativeMessageVerification.ts');
const { hyperbeamClaimSearchRequest } = require('../../ui/util/hyperbeamSearch.ts');
const { referenceInitMessage, referenceSetMessage, referenceTombstone } = require('../../ui/util/nativeReferences.ts');
const { claim_search, contentUrl, resolve, webPath } = require('./odyseeHyperbeamNode');
const { buildGoogleVideoMetadata } = require('./metadata/googleVideo');

function fixture(name) {
  return JSON.parse(readFileSync(path.join(__dirname, `../../tests/fixtures/lbry/${name}.json`), 'utf8'));
}

const stream = fixture('current');
const channel = stream['channel-evidence'];
const streamTxId = txIdFromTxid(stream.txid);

let owner, stranger, ownerAddress;
let store, requests;

async function sign(fields, key = owner, data = '') {
  const tags = Object.entries(fields).map(([name, value]) => ({ name, value: String(value) }));
  const item = createData(data, key, { tags });
  await item.sign(key);
  const id = await item.id;
  store.items.set(id, { bytes: item.getRaw(), fields, signer: key === owner ? ownerAddress : 'stranger' });
  return id;
}

function addLegacy(output, bytes = base64UrlToBytes(output['raw-transaction'])) {
  store.units.set(txIdFromTxid(output.txid), bytes);
  store.table.set(output['claim-id'], bytes);
}

// The node's reference discovery: the sets an owner signed for a reference.
function referenceSets(query) {
  const owners = query.match(/owners: \["([\w-]+)"\]/)[1];
  const referenceId = query.match(/values: \["([\w-]+)"\]/)[1];
  const edges = [...store.items]
    .filter(([, item]) => item.signer === owners && item.fields['reference-id'] === referenceId)
    .map(([id, item]) => ({
      node: { id, tags: [{ name: 'timestamp', value: String(item.fields.timestamp) }] },
      cursor: id,
    }));
  return { data: { transactions: { pageInfo: { hasNextPage: false }, edges } } };
}

function only(selectors) {
  const keys = selectors.only;
  return [...store.items]
    .filter(([, item]) => keys.every((key) => String(item.fields[key]) === String(selectors[key])))
    .map(([id]) => id);
}

beforeEach(() => {
  store = { units: new Map(), table: new Map(), items: new Map(), hits: [] };
  requests = [];
  addLegacy(stream);
  addLegacy(channel);
  globalThis.fetch = async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const read = searchParams.get('read');
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    requests.push({ path: pathname, read, body });
    if (pathname === '/~search-index@1.0/query') return Response.json({ ids: store.hits });
    if (pathname === '/~query@1.0/graphql') return Response.json(referenceSets(body.query));
    if (pathname === '/~query@1.0/only') return Response.json(only(body));
    if (pathname === '/~cache@1.0/read/raw') {
      const bytes = read.startsWith('~lbry@1.0/claims/')
        ? store.table.get(read.slice('~lbry@1.0/claims/'.length))
        : store.units.get(read);
      return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
    }
    const item = pathname === '/~cache@1.0/read' && store.items.get(read);
    return item ? new Response(new Uint8Array(item.bytes)) : new Response(null, { status: 404 });
  };
});

afterEach(() => {
  delete globalThis.fetch;
});

before(async () => {
  const { generateWallet, walletAddress } = await import('../../build/arweave-manifest.mjs');
  const wallet = generateWallet();
  owner = new ArweaveSigner(wallet);
  stranger = new ArweaveSigner(generateWallet());
  ownerAddress = walletAddress(wallet);
});

async function resolveOne(uri) {
  return (await resolve({ urls: [uri] }))[uri];
}

// A channel with its signup item and two later profile edits.
async function nativeChannel() {
  const first = await sign(nativeChannelItem('viewer'));
  const id = await sign(referenceInitMessage(first, 1000));
  const edits = [];
  for (const [title, timestamp] of [
    ['Viewer, first edit', 2000],
    ['Viewer, latest edit', 3000],
  ]) {
    const item = await sign(nativeChannelItem('viewer', { title, description: 'About', avatar_id: '', banner_id: '' }));
    edits.push(item);
    await sign(referenceSetMessage(id, item, timestamp));
  }
  return { id, first, edits };
}

async function nativeUpload(channelId, key = owner) {
  const dataId = await sign({ 'content-type': 'video/mp4' }, key, 'video bytes');
  const item = await sign(
    {
      type: 'video',
      name: 'clip',
      title: 'A clip',
      description: 'Short',
      'media-type': 'video/mp4',
      'data-id': dataId,
      ...(channelId && { 'channel-id': channelId }),
    },
    key
  );
  const id = await sign(referenceInitMessage(item, 1000), key);
  return { id, item, dataId };
}

describe('legacy claims', () => {
  test('an output is read by its path and its channel by its own key', async () => {
    const uri = `lbry://immutable_${streamTxId}.outputs.0`;
    const claim = await resolveOne(uri);
    assert.equal(claim.claim_id, stream['claim-id']);
    assert.equal(claim.value.title, stream.value.title);
    assert.equal(claim.is_channel_signature_valid, true);
    assert.equal(claim.signing_channel.name, channel['claim-name']);
    assert.equal(
      claim.canonical_url,
      `lbry://${channel['claim-name']}#${channel['claim-id']}/${stream['claim-name']}#${stream['claim-id']}`
    );
    // The page's playback worker reads, checks and decrypts the stream.
    assert.equal(claim.streaming_url, `${site}/lbry/${streamTxId}/outputs/0?node=${encodeURIComponent(site)}`);
    assert.equal(contentUrl(claim), undefined);
    assert.equal(webPath(uri), `/$/id/${streamTxId}/outputs/0`);
    assert.deepEqual(
      requests.map(({ path, read }) => `${path}?${read}`),
      [`/~cache@1.0/read/raw?${streamTxId}`, `/~cache@1.0/read/raw?~lbry@1.0/claims/${channel['claim-id']}`]
    );
  });

  test('a claim ID reads the claim table', async () => {
    const { items } = await claim_search({ claim_ids: [stream['claim-id']] });
    assert.deepEqual(
      items.map((claim) => [claim.claim_id, claim.immutable_id]),
      [[stream['claim-id'], `${streamTxId}/outputs/0`]]
    );
  });

  test('a name is found through the index and checked from its transaction', async () => {
    store.hits = [streamTxId];
    const uri = `lbry://${channel['claim-name']}#${channel['claim-id']}/${stream['claim-name']}`;
    assert.equal((await resolveOne(uri)).claim_id, stream['claim-id']);
    const search = requests.find(({ path }) => path === '/~search-index@1.0/query');
    assert.deepEqual(JSON.parse(search.body.where), {
      'claim-name': stream['claim-name'],
      'signing-channel-id': channel['claim-id'],
    });
  });

  test('changed transaction bytes show nothing', async () => {
    const bytes = base64UrlToBytes(stream['raw-transaction']);
    bytes[bytes.length - 5] ^= 1;
    store.units.set(streamTxId, bytes);
    assert.ok((await resolveOne(`lbry://immutable_${streamTxId}.outputs.0`)).error);
  });
});

describe('native references', () => {
  test('a channel shows its latest profile edit, by any of its IDs', async () => {
    const { id, first, edits } = await nativeChannel();
    for (const uri of [`lbry://@viewer#${id}`, `lbry://immutable_${first}`, `lbry://immutable_${edits[0]}`]) {
      const claim = await resolveOne(uri);
      assert.equal(claim.value.title, 'Viewer, latest edit', uri);
      assert.equal(claim.claim_id, id);
      assert.equal(claim.canonical_url, `lbry://@viewer#${id}`);
    }
    assert.equal((await resolveOne(`lbry://@someone-else#${id}`)).error.code, 'NOT_FOUND');
  });

  test("a set another key signed is not the channel's", async () => {
    const { id } = await nativeChannel();
    const forged = await sign(
      nativeChannelItem('viewer', { title: 'Forged', description: '', avatar_id: '', banner_id: '' }),
      stranger
    );
    await sign(referenceSetMessage(id, forged, 9000), stranger);
    assert.equal((await resolveOne(`lbry://@viewer#${id}`)).value.title, 'Viewer, latest edit');
  });

  test('an upload is signed by its channel only when the uploader owns it', async () => {
    const { id: channelId } = await nativeChannel();
    const own = await nativeUpload(channelId);
    const claim = await resolveOne(`lbry://immutable_${own.id}`);
    assert.equal(claim.value.title, 'A clip');
    assert.equal(claim.signing_channel.value.title, 'Viewer, latest edit');
    assert.equal(claim.streaming_url, `${site}/~cache@1.0/read?read=${own.dataId}`);
    assert.equal(contentUrl(claim), claim.streaming_url);
    assert.equal(webPath(claim.canonical_url), `/$/id/${own.id}`);

    const other = await nativeUpload(channelId, stranger);
    assert.equal((await resolveOne(`lbry://immutable_${other.id}`)).signing_channel, undefined);
  });

  test("an upload's video meta tags name its data by ID", async () => {
    const { id, dataId } = await nativeUpload();
    const uri = `lbry://immutable_${id}`;
    const head = await buildGoogleVideoMetadata(uri, await resolveOne(uri));
    const video = JSON.parse(head.match(/<script type="application\/ld\+json">([^]*)<\/script>/)[1]);
    assert.equal(video.name, 'A clip');
    assert.equal(video.contentUrl, `${site}/~cache@1.0/read?read=${dataId}`);
  });

  test('a tombstone hides an upload', async () => {
    const { id, item } = await nativeUpload();
    const tombstone = await sign(referenceTombstone(id));
    await sign(referenceSetMessage(id, tombstone, 2000));
    assert.ok((await resolveOne(`lbry://immutable_${id}`)).error);
    assert.ok((await resolveOne(`lbry://immutable_${item}`)).error);
  });

  test("a channel's listing asks the index for what its owner committed", async () => {
    const { id: channelId } = await nativeChannel();
    const upload = await nativeUpload(channelId);
    const stray = await nativeUpload(channelId, stranger);
    store.hits = [upload.item, upload.id, stray.id];
    const options = { channel_ids: [channelId], claim_type: 'stream', page_size: 50, not_tags: ['c:unlisted'] };
    const { items } = await claim_search(options);
    assert.deepEqual(
      items.map((claim) => claim.claim_id),
      [upload.id]
    );
    const search = requests.find(({ path }) => path === '/~search-index@1.0/query');
    const { until, ...request } = search.body;
    const { until: expected, ...page } = hyperbeamClaimSearchRequest(options, until);
    assert.equal(expected, until);
    assert.deepEqual(request, { ...page, signer: committerUri(ownerAddress) });
  });
});
