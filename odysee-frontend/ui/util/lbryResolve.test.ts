import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData } from 'warp-arbundles';
import { generateWallet } from '../../build/arweave-manifest.mjs';
import { base64UrlToBytes, parseTransaction, txIdFromTxid } from './lbryClaim';

// A stand-in node serving real chain transactions: by TxID, and through the
// claim table by claim ID. The page checks everything from these bytes.
function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../tests/fixtures/lbry/${name}.json`, import.meta.url), 'utf8'));
}

const stream = fixture('current');
const channel = stream['channel-evidence'];
const node = 'http://127.0.0.1:19760';

type Store = {
  units: Map<string, Uint8Array>;
  table: Map<string, Uint8Array>;
  hits: (where: Record<string, any>, any: Array<Record<string, any>>) => Array<string>;
  restricted?: string;
};

let store: Store;
let requests: Array<{ path: string; read?: string | null; accept?: string | null; body?: any }>;

// A request as the tests list it. A legacy channel's one lookup of native
// state is its profile edits (`legacyProfileReferenceKeys`).
function described({ path, read, body }: (typeof requests)[number]) {
  if (path === '/~query@1.0/only') return `${path}?${body['reference-type']}:${body['profile-id']}`;
  return read ? `${path}?${read}` : path;
}

const profileLookup = (claimId: string) => `/~query@1.0/only?odysee-profile:${claimId}`;

function add(output: Record<string, any>, bytes = base64UrlToBytes(output['raw-transaction'])) {
  store.units.set(txIdFromTxid(output.txid), bytes);
  store.table.set(output['claim-id'], bytes);
}

// The node's reply to a read by ID, in its default form: a transaction's
// fields as parts, with its bytes as `raw`. A plain read names the lbry@1.0
// commitment; a cache read carries only the node's own.
function transactionReply(bytes: Uint8Array, plain: boolean) {
  const boundary = 'B'.repeat(43);
  const part = (name: string, body: string | Uint8Array) => [
    new TextEncoder().encode(`--${boundary}\r\ncontent-disposition: form-data;name="${name}"\r\n\r\n`),
    typeof body === 'string' ? new TextEncoder().encode(body) : body,
    new TextEncoder().encode('\r\n'),
  ];
  const parts = [...part('outputs/0', 'claim'), ...part('raw', bytes), new TextEncoder().encode(`--${boundary}--`)];
  return new Response(new Uint8Array(parts.flatMap((chunk) => Array.from(chunk))), {
    headers: {
      'content-type': `multipart/form-data; boundary="${boundary}"`,
      'signature-input': plain
        ? 'comm-a=("outputs" "raw");alg="lbry@1.0/transaction"'
        : 'comm-b=("content-digest" "content-type" "outputs");alg="hmac-sha256", comm-c=("hashpath");alg="rsa-pss-sha512"',
    },
  });
}

function serve() {
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url, node);
    const read = searchParams.get('read');
    const accept = new Headers(options.headers).get('accept');
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    requests.push({ path: pathname, read, accept, body });
    if (pathname.endsWith('/~search-index@1.0/query'))
      return Response.json({ ids: store.hits(JSON.parse(body.where || '{}'), JSON.parse(body.any || '[]')) });
    if (pathname === '/~query@1.0/only') return Response.json([]);
    if (read && read === store.restricted) return Response.json({ body: 'Restricted by this node' }, { status: 451 });
    const unit = pathname.match(/^\/([\w-]{43})$/)?.[1] || (pathname === '/~cache@1.0/read' ? read : undefined);
    if (unit && accept !== 'application/ans104') {
      const tx = store.units.get(unit);
      return tx ? transactionReply(tx, unit !== read) : new Response(null, { status: 404 });
    }
    const plain = pathname.match(/^\/([\w-]{43})\/raw$/)?.[1];
    const bytes = plain
      ? store.units.get(plain)
      : pathname === '/~cache@1.0/read/raw'
        ? read?.startsWith('~lbry@1.0/claims/')
          ? store.table.get(read.slice('~lbry@1.0/claims/'.length))
          : store.units.get(read)
        : undefined;
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
  });
}

// A claim is named by its path in its transaction: `<TxID>/outputs/<nout>`.
function claimUri(txid: string) {
  return `lbry://immutable_${txIdFromTxid(txid)}.outputs.0`;
}

async function resolve(...urls: Array<string>) {
  const { fetchHyperbeamResolve } = await import('./hyperbeam');
  return fetchHyperbeamResolve({ urls });
}

beforeEach(() => {
  vi.stubGlobal('window', { location: new URL(node), navigator: { language: 'en' }, history: {} });
  store = { units: new Map(), table: new Map(), hits: () => [] };
  requests = [];
  add(stream);
  add(channel);
  serve();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('legacy claims read by ID', () => {
  it('reads an output by its path and attaches the channel that signed it', async () => {
    const uri = claimUri(stream.txid);
    const claim = (await resolve(uri))[uri];
    expect(claim).toMatchObject({
      claim_id: stream['claim-id'],
      name: stream['claim-name'],
      txid: txIdFromTxid(stream.txid),
      nout: 0,
      value_type: 'stream',
      is_channel_signature_valid: true,
      canonical_url: `lbry://${channel['claim-name']}#${channel['claim-id']}/${stream['claim-name']}#${stream['claim-id']}`,
      permanent_url: `lbry://${stream['claim-name']}#${stream['claim-id']}`,
      immutable_id: `${txIdFromTxid(stream.txid)}/outputs/0`,
      value: { title: stream.value.title, source: { sd_hash: stream['sd-hash'] } },
      signing_channel: { claim_id: channel['claim-id'], name: channel['claim-name'], value: { title: 'Veritasium' } },
    });
    expect(claim.streaming_url).toBe(
      `${node}/lbry/${txIdFromTxid(stream.txid)}/outputs/0?node=${encodeURIComponent(node)}`
    );
    // Reads by ID, the transaction, then the channel through the claim table,
    // and the channel's profile edits.
    expect(requests.map(described)).toEqual([
      `/~cache@1.0/read?${txIdFromTxid(stream.txid)}`,
      `/~cache@1.0/read/raw?~lbry@1.0/claims/${channel['claim-id']}`,
      profileLookup(channel['claim-id']),
    ]);
  });

  it.each([
    ['serves this page under its manifest', `${node}/${'M'.repeat(43)}/`, true],
    ['serves this page at its root', `${node}/`, false],
    ['is another node', `http://127.0.0.1:19761/${'M'.repeat(43)}/`, true],
    ['is named by a static host serving this page at its root', 'http://127.0.0.1:19761/', true],
  ])('reads a unit by plain ID unless GET /<ID> is this page, on a node that %s', async (_, page, plain) => {
    vi.stubGlobal('location', new URL(page));
    const uri = claimUri(stream.txid);
    expect((await resolve(uri))[uri].is_channel_signature_valid).toBe(true);
    const txId = txIdFromTxid(stream.txid);
    expect(requests.map(described)).toEqual([
      plain ? `/${txId}` : `/~cache@1.0/read?${txId}`,
      `/~cache@1.0/read/raw?~lbry@1.0/claims/${channel['claim-id']}`,
      profileLookup(channel['claim-id']),
    ]);
  });

  it('reads a claim ID through the claim table', async () => {
    const uri = `lbry://${stream['claim-name']}#${stream['claim-id']}`;
    expect((await resolve(uri))[uri]).toMatchObject({ claim_id: stream['claim-id'], is_channel_signature_valid: true });
  });

  it('reads a TxID search hit as the claim in that transaction', async () => {
    store.hits = () => [txIdFromTxid(stream.txid)];
    const { fetchHyperbeamSearch } = await import('./hyperbeam');
    const result = await fetchHyperbeamSearch({ page_size: 20 });
    expect(result.items.map((claim) => claim.claim_id)).toEqual([stream['claim-id']]);
  });

  it('refuses bytes the claim table returns for another claim', async () => {
    store.table.set(stream['claim-id'], base64UrlToBytes(fixture('mixed')['raw-transaction']));
    const uri = `lbry://${stream['claim-name']}#${stream['claim-id']}`;
    expect((await resolve(uri))[uri].error?.code).toBe('NOT_FOUND');
  });

  it('keeps an unsigned stream without a channel', async () => {
    const unsigned = fixture('current-unsigned');
    add(unsigned);
    const uri = claimUri(unsigned.txid);
    const claim = (await resolve(uri))[uri];
    expect(claim.claim_id).toBe(unsigned['claim-id']);
    expect(claim.signing_channel).toBeUndefined();
    expect(claim.is_channel_signature_valid).toBeUndefined();
  });

  it.each(['missing', 'another channel'])('shows a stream whose channel is %s without one', async (mode) => {
    if (mode === 'missing') store.table.delete(channel['claim-id']);
    else
      store.table.set(channel['claim-id'], base64UrlToBytes(fixture('mixed')['channel-evidence']['raw-transaction']));
    const uri = claimUri(stream.txid);
    const claim = (await resolve(uri))[uri];
    expect(claim.claim_id).toBe(stream['claim-id']);
    expect(claim.signing_channel).toBeUndefined();
    expect(claim.is_channel_signature_valid).toBe(false);
  });

  it('does not attribute a stream whose signature was changed', async () => {
    const bytes = base64UrlToBytes(stream['raw-transaction']);
    const claimBytes = base64UrlToBytes(stream.claim);
    const at = Buffer.from(bytes).indexOf(Buffer.from(claimBytes));
    expect(at).toBeGreaterThan(0);
    bytes[at + 40] ^= 1;
    const changed = await parseTransaction(bytes);
    store.units.set(changed.id, bytes);
    const uri = claimUri(changed.txid);
    const claim = (await resolve(uri))[uri];
    expect(claim.claim_id).toBe(changed.outputs[0].claimId);
    expect(claim.signing_channel).toBeUndefined();
    expect(claim.is_channel_signature_valid).toBe(false);
  });

  it('reads a channel and its metadata from its own transaction', async () => {
    const uri = `lbry://${channel['claim-name']}#${channel['claim-id']}`;
    const claim = (await resolve(uri))[uri];
    expect(claim).toMatchObject({
      claim_id: channel['claim-id'],
      value_type: 'channel',
      value: { title: 'Veritasium', cover: { url: 'https://thumbnails.lbry.com/banner-UCHnyfMqiRRG1u-2MsSQLbXA' } },
    });
    expect(claim.streaming_url).toBeUndefined();
    const { fetchHyperbeamClaimsByIds } = await import('./hyperbeam');
    expect(await fetchHyperbeamClaimsByIds([channel['claim-id']])).toMatchObject([
      { claim_id: channel['claim-id'], name: '@veritasium' },
    ]);
  });

  it('omits the unset release time of a legacy stream and keeps its whole name', async () => {
    for (const name of ['unset-release', 'emoji']) {
      const output = fixture(name);
      add(output);
      add(output['channel-evidence']);
      const uri = claimUri(output.txid);
      const claim = (await resolve(uri))[uri];
      expect(claim.name).toBe(output['claim-name']);
      expect(claim.is_channel_signature_valid).toBe(true);
      if (name === 'unset-release') expect(claim.value).not.toHaveProperty('release_time');
    }
  });

  it('refuses a repost whose target the claim table does not hold', async () => {
    const repost = fixture('repost');
    add(repost);
    add(repost['channel-evidence']);
    const uri = claimUri(repost.txid);
    expect((await resolve(uri))[uri].error?.code).toBe('NOT_FOUND');
    expect(requests.some(({ read }) => read === '~lbry@1.0/claims/78800e9e84b359438cf5117f5d6998ea2f18d333')).toBe(
      true
    );
  });

  it('shows the node restriction for a transaction', async () => {
    store.restricted = txIdFromTxid(stream.txid);
    const uri = claimUri(stream.txid);
    expect((await resolve(uri))[uri].hyperbeam?.content_restriction).toMatchObject({
      status: 451,
      message: 'Restricted by this node',
    });
  });
});

describe('legacy names', () => {
  beforeEach(() => {
    store.hits = (where) => {
      if (where['claim-name'] === channel['claim-name']) return [txIdFromTxid(channel.txid)];
      if (where['claim-name'] === stream['claim-name'] && where['signing-channel-id'] === channel['claim-id'])
        return [txIdFromTxid(fixture('mixed').txid), txIdFromTxid(stream.txid)];
      return [];
    };
  });

  it('resolves a channel and a stream in it by name and claim ID prefix', async () => {
    const uri = `lbry://${channel['claim-name']}#fb/${stream['claim-name']}#1a`;
    expect((await resolve(uri))[uri]).toMatchObject({ claim_id: stream['claim-id'] });
    const searches = requests.filter(({ path }) => path.endsWith('/~search-index@1.0/query'));
    expect(searches.map(({ body }) => JSON.parse(body.where))).toEqual([
      { 'claim-name': channel['claim-name'] },
      { 'claim-name': stream['claim-name'], 'signing-channel-id': channel['claim-id'] },
    ]);
  });

  it.each([`#fc/${stream['claim-name']}#1a`, `#fb/${stream['claim-name']}#2`, `#fb/another#1a`])(
    'finds nothing for %s',
    async (path) => {
      const uri = `lbry://${channel['claim-name']}${path}`;
      expect((await resolve(uri))[uri].error?.code).toBe('NOT_FOUND');
    }
  );

  it('finds a bare name with one search over both name keys', async () => {
    const name = stream['claim-name'];
    store.hits = (_, any) =>
      any.some((object) => object['claim-name'] === name && object.name === name)
        ? [`${txIdFromTxid(stream.txid)}/outputs/0`]
        : [];
    const uri = `lbry://${name}`;
    expect((await resolve(uri))[uri]).toMatchObject({ claim_id: stream['claim-id'] });
    expect(requests.filter(({ path }) => path.endsWith('/~search-index@1.0/query'))).toHaveLength(1);
    expect(requests.filter(({ path }) => path.startsWith('/~query@1.0')).map(described)).toEqual([
      profileLookup(channel['claim-id']),
    ]);
  });

  it('lets a claim ID decide over a native upload with the same name', async () => {
    const uri = `lbry://${stream['claim-name']}#${stream['claim-id']}`;
    expect((await resolve(uri))[uri].claim_id).toBe(stream['claim-id']);
    expect(requests.filter(({ path }) => path.startsWith('/~query@1.0')).map(described)).toEqual([
      profileLookup(channel['claim-id']),
    ]);
  });
});

describe('other permaweb items', () => {
  // A signed item the page did not write. The node's reply to a read by ID
  // carries its fields as headers and names its commitment's device; the
  // page checks it from its ANS-104 form.
  async function serveItem(tags: Record<string, string>, ans104 = true) {
    const signer = new ArweaveSigner(generateWallet());
    const item = createData(new Uint8Array([137, 80, 78, 71]), signer, {
      tags: Object.entries(tags).map(([name, value]) => ({ name, value })),
    });
    await item.sign(signer);
    const id = await item.id;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      const { searchParams } = new URL(url, node);
      requests.push({ path: new URL(url, node).pathname, read: searchParams.get('read') });
      if (url.endsWith('/~search-index@1.0/query')) return Response.json({ ids: store.hits({}, []) });
      if (searchParams.get('read') !== id) return new Response(null, { status: 404 });
      if (new Headers(options.headers).get('accept') === 'application/ans104')
        return ans104 ? new Response(new Uint8Array(item.getRaw())) : new Response(null, { status: 404 });
      const fields = Object.fromEntries(Object.entries(tags).map(([name, value]) => [name.toLowerCase(), value]));
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        headers: { ...fields, 'signature-input': 'comm-a=("data" "content-type");alg="ans104@1.0/rsa-pss-sha256"' },
      });
    });
    return id;
  }

  it('shows a signed item from its own ANS-110 tags and plays its data by type', async () => {
    const tags = {
      Title: 'A permaweb picture',
      Description: 'Not from Odysee',
      Type: 'image',
      'Content-Type': 'image/png',
    };
    const id = await serveItem(tags);
    const uri = 'lbry://immutable_' + id;
    const claim = (await resolve(uri))[uri];
    expect(claim).toMatchObject({
      claim_id: id,
      name: 'a-permaweb-picture',
      value: { title: tags.Title, description: tags.Description, stream_type: 'image' },
      hyperbeam: { commitment_verification: 'verified' },
    });
    expect(claim.signing_channel).toBeUndefined();
    expect(claim.streaming_url).toBe(`${node}/~cache@1.0/read?read=${id}`);
    expect(claim.value.source.media_type).toBe('image/png');
    // One read by ID, then its ANS-104 form for the verifier.
    expect(requests.map(({ path, read }) => `${path}?${read}`)).toEqual([
      `/~cache@1.0/read?${id}`,
      `/~cache@1.0/read?${id}`,
    ]);
  });

  it('shows a message the verifier cannot check as unverified, named by its ID without a title', async () => {
    const id = await serveItem({ 'Content-Type': 'image/png' }, false);
    const uri = 'lbry://immutable_' + id;
    const claim = (await resolve(uri))[uri];
    expect(claim).toMatchObject({
      claim_id: id,
      name: id,
      value: { title: id, stream_type: 'image' },
      hyperbeam: { commitment_verification: 'unverified', untitled: true },
    });
    expect(claim.streaming_url).toBe(`${node}/~cache@1.0/read?read=${id}`);
  });

  it('hides an unverified message that claims to be an Odysee record', async () => {
    const id = await serveItem({ device: 'reference@1.0', 'Reference-Value': 'R'.repeat(43) }, false);
    const uri = 'lbry://immutable_' + id;
    expect((await resolve(uri))[uri].error?.code).toBe('NOT_FOUND');
  });

  it('lists only titled messages from a search', async () => {
    const untitled = await serveItem({ 'Content-Type': 'image/png' });
    store.hits = () => [untitled];
    const { fetchHyperbeamSearch } = await import('./hyperbeam');
    expect((await fetchHyperbeamSearch({ page_size: 20 })).items).toEqual([]);
    const titled = await serveItem({ Title: 'Listed', 'Content-Type': 'image/png' });
    store.hits = () => [titled];
    expect((await fetchHyperbeamSearch({ page_size: 20 })).items.map((claim) => claim.claim_id)).toEqual([titled]);
  });
});
