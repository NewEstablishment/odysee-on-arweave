import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData, DataItem } from 'warp-arbundles';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';
import { uploadHls } from '../services/hlsUpload';
import { lbryOutpointCommitmentId } from './lbryCommitment';
import { flatMessage } from './nativeWrite.mjs';
import { verifyNativeMessage } from './nativeMessageVerification';
import { NATIVE_UPLOAD_TYPES, nativeUploadItem, normalizeNativeUpload } from './nativeUploads';
import { referenceInitMessage, referenceSetMessage } from './nativeReferences';
import { walletSigner } from './walletSigner';

// Original ANS-104 responses from the local test nodes.
const comment = '0cSdwT1mSQTNNE1DgWBC8Fib76tG5-R9XTxGThQzU_g';
const upload = 'L8mX72xQstkZzKo8z_nSB9avvXeBzyPQny1HeQ2nvVI';
const linked = 'C3g0uJdC0uduyhaD9PnWj-daeBlOM0403dUSBP-jChI';
const piece = 'VPj0W7xQBDFe_mgjOFZxY4XYhHFFFhdtlK8kj0kS7y0';
const wallet = generateWallet();
const signer = new ArweaveSigner(wallet);

async function sign(fields: Record<string, string>, data: Uint8Array | string = '', key = signer) {
  const tags = Object.entries(fields).map(([name, value]) => ({ name, value }));
  const item = createData(data, key, { tags });
  await item.sign(key);
  return { id: await item.id, bytes: item.getRaw() };
}

function fixture(id: string) {
  return readFileSync(new URL(`../../tests/fixtures/native/${id}.ans104`, import.meta.url));
}

function verify(bytes: Uint8Array | null, id = comment) {
  return verifyNativeMessage(id, {
    loadItem: async () => bytes && new Uint8Array(bytes).buffer,
  });
}

describe('native message verification', () => {
  it('derives the browser signer, tags and body from the signed item', async () => {
    expect(await verify(fixture(comment))).toMatchObject({
      messageId: comment,
      owner: 'lBdZtRu7TbxWJO7RsWjgw5qijUikjckg00xN4c6sE6k',
      payload: { type: 'comment', body: 'Watching mxlrrqmi', timestamp: '1797161875' },
    });
  });

  it('rejects a changed tag value', async () => {
    const bytes = fixture(comment);
    const offset = bytes.indexOf('viewer-mxlrrqmi');
    expect(offset).toBeGreaterThan(0);
    bytes[offset] ^= 1;
    expect(await verify(bytes)).toBeNull();
  });

  it('rejects a changed data byte', async () => {
    const bytes = fixture(comment);
    bytes[bytes.length - 1] ^= 1;
    expect(await verify(bytes)).toBeNull();
  });

  it('rejects a replacement owner key', async () => {
    const item = new DataItem(fixture(comment));
    item.rawOwner = new DataItem(fixture(upload)).rawOwner;
    expect(await verify(item.getRaw())).toBeNull();
  });

  it('rejects a genuine item returned for another ID', async () => {
    expect(await verify(fixture(comment), upload)).toBeNull();
  });

  it('rejects the entire item when a signed field is a link', async () => {
    expect(await verify(fixture(linked), linked)).toBeNull();
  });

  it('rejects links in unknown, repeated, revision and body fields', async () => {
    const link = 'ao:' + comment;
    for (const fields of [{ items: link, meta: link }, { 'revision-of': link }, { name: link, Name: 'other' }]) {
      const { id, bytes } = await sign({ title: 'Test', ...fields });
      expect(await verify(bytes, id)).toBeNull();
    }
    const { id, bytes } = await sign({ 'ao-data-key': 'body' }, link);
    expect(await verify(bytes, id)).toBeNull();
  });

  it('signs structured fields as text without changing their contents', async () => {
    const tags = ['a\\b', ' a', 'a ', '', '日本語'];
    const fields = flatMessage({ tags, meta: { a: 1 }, items: ['a', 'b'] });
    const { id, bytes } = await sign(fields);
    expect((await verify(bytes, id)).payload).toEqual({
      tags: JSON.stringify(tags),
      meta: '{"a":1}',
      items: '["a","b"]',
    });
  });

  it('returns signed image bytes', async () => {
    const data = readFileSync(new URL('../component/channelThumbnail/gerbil.png', import.meta.url));
    const { id, bytes } = await sign({ 'Content-Type': 'image/png' }, data);
    expect(data.equals((await verify(bytes, id)).payload.data)).toBe(true);
  });

  it('returns signed video bytes', async () => {
    const bytes = fixture(piece);
    expect(new DataItem(bytes).rawData.equals((await verify(bytes, piece)).payload.data)).toBe(true);
  });

  it('uses the media type even when binary data happens to be valid UTF-8', async () => {
    const { id, bytes } = await sign({ 'Content-Type': 'video/mp4' }, 'abc');
    expect((await verify(bytes, id)).payload.data).toEqual(Buffer.from('abc'));
  });

  it('decodes text independently of unrelated tags', async () => {
    const { id, bytes } = await sign({ 'hls-key': 'ignored', 'Content-Type': 'text/plain' }, 'café');
    expect((await verify(bytes, id)).payload.data).toBe('café');
  });

  it('preserves undecodable bytes even when labelled as text', async () => {
    const { id, bytes } = await sign({ 'Content-Type': 'text/plain' }, Uint8Array.of(255));
    expect((await verify(bytes, id)).payload.data).toEqual(Buffer.from([255]));
  });

  it('requires the original bytes', async () => {
    expect(await verify(null)).toBeNull();
  });
});

describe('native message writes', () => {
  const base = 'http://127.0.0.1:19524';
  const address = walletAddress(wallet);
  const browser = walletSigner(base, { provider: 'wander', address });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses exact links before asking either wallet to sign', async () => {
    const link = 'ao:' + upload;
    const request = vi.fn(() => {
      throw new Error('Unexpected wallet request');
    });
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('window', { arweaveWallet: { connect: vi.fn(), getActiveAddress: request, signDataItem: request } });
    for (const writer of [walletSigner(base), browser]) {
      for (const key of ['body', 'title', 'description', 'Topic:tag']) {
        await expect.soft(writer.write({ [key]: link }, 'message')).rejects.toThrow('AO link');
      }
    }
    expect(request).not.toHaveBeenCalled();
    expect(flatMessage({ body: 'See ' + link })).toEqual({ body: 'See ' + link });
  });

  it('signs one playlist topic for News and news with a browser wallet', async () => {
    const file = readFileSync(new URL('../../tests/fixtures/native/frame.mp4', import.meta.url));
    const { playlist } = await uploadHls(new Blob([file]), async () => piece);
    const message = nativeUploadItem(
      { name: 'clip', media_type: 'video/mp4' },
      { playlist },
      { title: 'Clip', tags: ['News', 'news'] }
    );
    vi.stubGlobal('window', {
      arweaveWallet: {
        connect: vi.fn(),
        getActiveAddress: () => address,
        async signDataItem({ data, tags }) {
          const item = createData(data, signer, { tags });
          await item.sign(signer);
          return item.getRaw();
        },
      },
    });
    let bytes: Buffer;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      if (url.endsWith('/~meta@1.0/info/bundler-ans104')) return new Response('http://127.0.0.1:19544');
      bytes = Buffer.from(options.body as Uint8Array);
      const id = await new DataItem(bytes).id;
      return Response.json({ id, commitments: { [id]: { 'commitment-device': 'ans104@1.0' } } }, { headers: { id } });
    });
    const id = await browser.write(message, 'upload');
    const tags = new DataItem(bytes).tags;
    expect.soft(tags.filter(({ name }) => /^topic:/i.test(name))).toHaveLength(1);
    expect.soft(tags.filter(({ name }) => ['Title', 'Type', 'Content-Type'].includes(name))).toEqual([
      { name: 'Content-Type', value: 'application/vnd.apple.mpegurl' },
      { name: 'Title', value: 'Clip' },
      { name: 'Type', value: 'video' },
    ]);
    const verified = await verify(bytes, id);
    expect(verified).toMatchObject({ payload: { 'topic:news': 'News', data: playlist } });
    expect(normalizeNativeUpload(verified.payload)).toMatchObject({ content: { playlist } });
  });
});

describe('native record display', () => {
  const profile = 'Qa0Au9iRIvRa2MwtxdddcPTv2wSXEmlGLkK9-HQMyfY';
  const target = 'LQ8rZ8vs-t6QM8qwZFTr5O9PrUHCSLHZG3qjNEox7-Q';
  let record: { id: string; bytes: Uint8Array };

  beforeEach(() => {
    record = { id: comment, bytes: fixture(comment) };
    vi.stubGlobal('window', {
      location: new URL('http://127.0.0.1:19523'),
      navigator: { language: 'en' },
      history: {},
    });
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/~query@1.0/only') return Response.json([record.id]);
      const id = searchParams.get('read');
      if (!id || ![upload, record.id, profile].includes(id)) return new Response(null, { status: 404 });
      return new Headers(options.headers).get('accept') === 'application/ans104'
        ? new Response(id === record.id ? new Uint8Array(record.bytes) : fixture(id))
        : Response.json({ name: 'wrong-name', title: 'Changed' });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  type Signed = { id: string; bytes: Uint8Array; owner?: string; fields?: Record<string, string> };

  // A signed item whose tags answer the mocked match index and GraphQL.
  async function signed(message: Record<string, any>, data: Uint8Array | string = '', key = signer) {
    const fields = Object.fromEntries(Object.entries(message).map(([name, value]) => [name, String(value)]));
    const item = await sign(fields, data, key);
    const tags = Object.fromEntries(Object.entries(fields).map(([name, value]) => [name.toLowerCase(), value]));
    return { ...item, owner: (await verify(item.bytes, item.id)).owner, fields: tags };
  }

  // An upload: a file item and a reference init by the same signer.
  async function uploaded(fields: Record<string, string>, timestamp?: number, key = signer) {
    const item = await signed(
      {
        Title: 'Movie',
        Type: 'video',
        name: 'movie',
        'media-type': 'video/mp4',
        'data-id': piece,
        'streaming-url': `/~cache@1.0/read/body?read=${piece}`,
        ...fields,
      },
      '',
      key
    );
    const init = referenceInitMessage(item.id, timestamp ?? 0);
    if (timestamp === undefined) delete init.timestamp;
    return { item, reference: await signed(init, '', key) };
  }

  // Discovery answers with the given IDs, or `ids` filtered by selectors.
  function serve(items: Array<Signed>, ids: string[] | null = items.map((item) => item.id), owner?: string) {
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url, window.location.origin);
      if (pathname.endsWith('/~search-index@1.0/query')) return Response.json({ ids });
      if (pathname === '/~query@1.0/only') {
        const { only, ...selectors } = JSON.parse(options.body as string);
        // An unavailable index fails upload discovery only.
        if (!ids)
          return NATIVE_UPLOAD_TYPES.includes(selectors.type) ? new Response(null, { status: 503 }) : Response.json([]);
        const match = (item?: Signed) => only.every((key: string) => item?.fields?.[key] === selectors[key]);
        return Response.json(ids.filter((id) => match(items.find((item) => item.id === id))));
      }
      if (pathname === '/~query@1.0/graphql') {
        const { query } = JSON.parse(options.body as string);
        const [, authority, reference] = query.match(/owners: \["([\w-]+)"\].*values: \["([\w-]+)"\]/);
        const edges = items
          .filter((item) => item.owner === authority && item.fields?.['reference-id'] === reference)
          .map((item) => ({
            node: { id: item.id, block: null, tags: [{ name: 'timestamp', value: item.fields.timestamp }] },
            cursor: item.id,
          }));
        return Response.json({ data: { transactions: { pageInfo: { hasNextPage: false }, edges } } });
      }
      if (pathname.endsWith('/commit/committers')) return Response.json({ 1: owner });
      if (url.includes('claim-meta')) return Response.json({ timestamp: 1234 });
      const item = items.find((entry) => entry.id === searchParams.get('read'));
      return item ? new Response(new Uint8Array(item.bytes)) : new Response(null, { status: 404 });
    });
  }

  it('rejects other signed kinds in both immutable resolution and search', async () => {
    const fields = { 'claim-id': upload };
    const message = { ...fields, schema: 'odysee-comment@1.0', type: 'comment', 'ao-data-key': 'body' };
    const body = JSON.stringify({ title: 'Forged by a comment', signing_channel: { name: '@official' } });
    const listed = await uploaded({});
    const comment = await signed(message, 'Just a comment');
    const other = new ArweaveSigner(generateWallet());
    const wrong = await Promise.all([
      comment,
      signed(message, body),
      signed({ ...fields, title: 'Forged by a bare record' }),
      signed({ ...fields, schema: 'odysee-reaction@1.0', type: 'reaction', title: 'Forged by a reaction' }),
      signed({ Type: 'video', Title: 'No media', name: 'no-media', 'media-type': 'video/mp4' }),
      signed({ schema: 'odysee-comment@1.0', type: 'channel', name: 'wrong' }),
      signed(referenceInitMessage(comment.id, 1)),
      signed(referenceInitMessage(listed.item.id, 1), '', other),
      uploaded({ name: 'unreferenced' }).then(({ item }) => item),
    ]);
    const items = [...wrong, listed.item, listed.reference, { id: profile, bytes: fixture(profile) }];
    serve(
      items,
      items.map((item) => item.id)
    );
    const { fetchHyperbeamResolve, fetchHyperbeamSearch } = await import('./hyperbeam');
    const urls = wrong.map(({ id }) => 'lbry://immutable_' + id);
    const result = await fetchHyperbeamResolve({ urls });
    for (const uri of urls) expect.soft(result[uri]?.error?.code).toBe('NOT_FOUND');
    const search = await fetchHyperbeamSearch({ page_size: 20 });
    expect(search.items.map((claim) => claim.claim_id)).toEqual([listed.reference.id, profile]);
  });

  it('shows the reference head for every ID of an upload and ignores embedded claim fields', async () => {
    const body = JSON.stringify({ title: 'Injected', signing_channel: { name: '@official' } });
    const channel = await signed({ type: 'channel', name: 'author', claim_id: profile, 'ao-data-key': 'body' }, body);
    const injected = { 'claim-id': upload, claim_id: 'a'.repeat(40), value_type: 'channel', 'signing-channel': 'x' };
    const { item, reference } = await uploaded(
      { ...injected, Title: 'Original', 'channel-id': channel.id, Topic: 'one' },
      1000
    );
    const edit = await signed({ ...item.fields, title: 'Edited', 'channel-id': channel.id });
    const set = await signed(referenceSetMessage(reference.id, edit.id, 2000));
    const foreign = await signed(
      referenceSetMessage(reference.id, item.id, 3000),
      '',
      new ArweaveSigner(generateWallet())
    );
    const unreferenced = await signed({ ...item.fields, title: 'Never published' });
    serve([channel, item, reference, edit, set, foreign, unreferenced]);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const ids = [reference, item, edit, set, channel, unreferenced].map(({ id }) => id);
    const urls = ids.map((id) => 'lbry://immutable_' + id);
    const result = await fetchHyperbeamResolve({ urls });
    for (const url of urls.slice(0, 4)) {
      expect.soft(result[url]).toMatchObject({
        claim_id: reference.id,
        immutable_id: reference.id,
        canonical_url: 'lbry://immutable_' + reference.id,
        value_type: 'stream',
        value: { title: 'Edited' },
        signing_channel: { claim_id: channel.id, name: '@author' },
        hyperbeam: { reference_id: reference.id, item_id: edit.id, commitment_verification: 'verified' },
      });
    }
    expect(result[urls[4]]).toMatchObject({ claim_id: channel.id, value_type: 'channel', name: '@author' });
    expect(result[urls[5]]).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('shows a head found by an older version only if the head matches the filters', async () => {
    const { item, reference } = await uploaded({ 'Topic:news': 'news' }, 1000);
    // The edit replaces the news tag with a mature one.
    const fields = Object.entries(item.fields).filter(([key]) => key !== 'topic:news');
    const mature = await signed({ ...Object.fromEntries(fields), 'topic:mature': 'mature', nsfw: '1' });
    const set = await signed(referenceSetMessage(reference.id, mature.id, 2000));
    serve([item, reference, mature, set]);
    // The index found only the first version.
    const discover = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) =>
      url.endsWith('/~search-index@1.0/query') ? Response.json({ ids: [item.id] }) : discover(url, options)
    );
    const { fetchHyperbeamSearch } = await import('./hyperbeam');
    expect((await fetchHyperbeamSearch({})).items).toEqual([]);
    expect((await fetchHyperbeamSearch({ nsfw: true, any_tags: ['news'] } as any)).items).toEqual([]);
    const [claim] = (await fetchHyperbeamSearch({ nsfw: true })).items;
    expect(claim).toMatchObject({ claim_id: reference.id, value: { tags: ['mature'] } });
  });

  it('dates an upload without a release time from its signed reference alone', async () => {
    const { item, reference } = await uploaded({}, 123_000);
    serve([item, reference]);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const uri = 'lbry://immutable_' + reference.id;
    const requests = vi.spyOn(globalThis, 'fetch');
    const result = await fetchHyperbeamResolve({ urls: [uri] });
    expect(result[uri].meta.creation_timestamp).toBe(123);
    expect(requests.mock.calls.map(([url]) => (url as string).replace(window.location.origin, ''))).toEqual([
      '/~cache@1.0/read?read=' + reference.id,
      '/~query@1.0/graphql',
      '/~cache@1.0/read?read=' + item.id,
    ]);
  });

  it('ignores claim IDs and unsigned dates supplied for a native upload', async () => {
    const { item, reference } = await uploaded({
      'claim-id': upload,
      claim_id: 'a'.repeat(40),
      value_type: 'channel',
      signing_channel: 'unverified',
    });
    serve([item, reference]);
    const { fetchHyperbeamSearch } = await import('./hyperbeam');
    const [claim] = (await fetchHyperbeamSearch({})).items;
    expect(claim).toMatchObject({ claim_id: reference.id, value_type: 'stream', timestamp: 0 });
    expect(claim.signing_channel).toBeUndefined();

    const { claimsReducer } = await import('../redux/reducers/claims');
    const { RESOLVE_URIS_SUCCESS } = await import('constants/action_types');
    const resolve = (stream: any) => ({ type: RESOLVE_URIS_SUCCESS, data: { resolveInfo: { movie: { stream } } } });
    const previous = claimsReducer(undefined, resolve({ ...claim, value: { audio: { duration: 123 } } }));
    expect(claimsReducer(previous, resolve(claim)).byId[reference.id].value.audio).toBeUndefined();
  });

  it('counts only uploads signed by this channel owner for this channel', async () => {
    const channel = await signed({ type: 'channel', name: 'creator' });
    const own = await uploaded({ 'channel-id': channel.id });
    const other = await uploaded({ 'channel-id': profile });
    const foreign = await uploaded({ 'channel-id': channel.id }, 1, new ArweaveSigner(generateWallet()));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'hyperbeam-account' ? JSON.stringify({ name: 'creator', id: channel.id }) : null,
    });
    const items = [channel, own.item, own.reference, other.item, other.reference, foreign.item, foreign.reference];
    serve(
      items,
      [own.item.id, other.item.id, foreign.item.id, own.item.id, ...items.map(({ id }) => id)],
      channel.owner
    );
    const { fetchHyperbeamChannelListMine } = await import('./hyperbeam');
    const list = await fetchHyperbeamChannelListMine();
    expect.soft(list.items[0].meta.claims_in_channel).toBe(1);

    const { claimsReducer } = await import('../redux/reducers/claims');
    const { FETCH_CHANNEL_LIST_COMPLETED } = await import('constants/action_types');
    const action = { type: FETCH_CHANNEL_LIST_COMPLETED, data: { claims: list.items } };
    const previous = claimsReducer(undefined, action);
    serve([channel], null, channel.owner);
    const failed = await fetchHyperbeamChannelListMine();
    expect.soft(failed.items[0].meta).not.toHaveProperty('claims_in_channel');
    const retained = claimsReducer(previous, { ...action, data: { claims: failed.items } });
    expect.soft(retained.byId[channel.id].meta.claims_in_channel).toBe(1);
    serve([channel], [channel.id], channel.owner);
    const refresh = await fetchHyperbeamChannelListMine();
    const next = claimsReducer(retained, { ...action, data: { claims: refresh.items } });
    expect(next.byId[channel.id].meta.claims_in_channel).toBe(0);
  });

  it('uses only the verified profile for the channel link', async () => {
    const { fetchHyperbeamCommentList } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    expect(list.items[0]).toMatchObject({
      channel_id: profile,
      channel_name: 'viewer-mxlrrqmi',
      channel_url: 'lbry://@viewer-mxlrrqmi#' + profile,
    });
  });

  it('ignores author-supplied channel fields and reply counts when the profile does not match', async () => {
    record = await sign(
      {
        schema: 'odysee-comment@1.0',
        type: 'comment',
        'claim-id': target,
        'profile-id': profile,
        'profile-name': 'viewer-mxlrrqmi',
        'channel-name': 'claimed',
        'channel-id': profile,
        'channel-url': 'lbry://@claimed#' + profile,
        'mentioned-channels': JSON.stringify([{ claimId: profile }]),
        replies: '50',
        'ao-data-key': 'body',
      },
      'Genuine comment'
    );
    const { fetchHyperbeamCommentList, fetchHyperbeamCommentById } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    const item = list.items[0];
    expect(item.comment).toBe('Genuine comment');
    expect(item.mentioned_channels).toEqual([{ claimId: profile }]);
    expect(item.channel_name).toBeUndefined();
    expect(item.channel_id).toBeUndefined();
    expect(item.channel_url).toBeUndefined();
    expect(item.replies).toBe(0);
    const direct = await fetchHyperbeamCommentById({ comment_id: record.id });
    expect(direct.item.replies).toBe(0);
  });

  it('requires the signed name even when discovery and JSON agree on a different name', async () => {
    const { item, reference } = await uploaded({ name: 'clip-mxm49uoh', Title: 'Candidate mxm49uoh' });
    const items = [item, reference];
    serve(items);
    // Discovery answers every selector with the upload.
    const discover = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) =>
      new URL(url).pathname === '/~query@1.0/only' && JSON.parse(options.body as string).name
        ? Response.json(JSON.parse(options.body as string).type === 'video' ? [item.id] : [])
        : discover(url, options)
    );
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const urls = ['lbry://clip-mxm49uoh', 'lbry://wrong-name'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].name).toBe('clip-mxm49uoh');
    expect(claims[urls[0]].value.title).toBe('Candidate mxm49uoh');
    expect(claims[urls[1]]).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('resolves a shared upload name only under its verified channel', async () => {
    const other = new ArweaveSigner(generateWallet());
    const first = await signed({ type: 'channel', name: 'first' });
    const second = await signed({ type: 'channel', name: 'second' }, '', other);
    const a = await uploaded({ 'channel-id': first.id }, 1000);
    const b = await uploaded({ 'channel-id': second.id }, 3000, other);
    const foreign = await uploaded({ 'channel-id': first.id }, 2000, other);
    const items = [first, second, a.item, a.reference, b.item, b.reference, foreign.item, foreign.reference];
    serve(items);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const urls = [
      `lbry://@first#${first.id}/movie`,
      `lbry://@second#${second.id}/movie`,
      'lbry://@first/movie',
      'lbry://movie',
      `lbry://@first#${second.id}/movie`,
      `lbry://@first#${first.id}/movie#${b.reference.id}`,
      `lbry://@first#${first.id}/movie#${foreign.reference.id}`,
    ];
    const result = await fetchHyperbeamResolve({ urls });
    expect(urls.map((url) => result[url].claim_id || result[url].error.code)).toEqual([
      a.reference.id,
      b.reference.id,
      a.reference.id,
      b.reference.id,
      'NOT_FOUND',
      'NOT_FOUND',
      'NOT_FOUND',
    ]);
  });

  function currentStream(name = 'current') {
    return JSON.parse(readFileSync(new URL(`../../tests/fixtures/lbry/${name}.json`, import.meta.url), 'utf8'));
  }

  async function resolveLegacy(
    fields: Record<string, any>,
    source = currentStream(),
    detached = false,
    byOutpoint = false
  ) {
    const stream = { ...source, ...fields };
    const channel = stream['channel-evidence'];
    const id = await lbryOutpointCommitmentId(stream.txid, stream.nout);
    const locator = detached && (await lbryOutpointCommitmentId(channel.txid, channel.nout));
    if (detached) delete stream['channel-evidence'];
    const uri = byOutpoint ? `lbry://out_${stream.txid}_${stream.nout}` : 'lbry://immutable_' + id;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (url.endsWith('/verify-outpoint')) return Response.json({ body: true });
      if (new Headers(options.headers).get('accept') === 'application/ans104')
        return new Response(null, { status: 404 });
      const params = new URL(url).searchParams;
      const key = params.get('outpoint-id') || params.get('read');
      const output = key === locator ? channel : stream;
      if (!output || output.missing) return new Response(null, { status: 404 });
      if (!params.has('outpoint-id')) return Response.json(output);
      const proof = {
        'commitment-device': 'lbry@1.0',
        'native-id-type': 'outpoint',
        'native-id': output.txid + output.nout.toString(16).padStart(8, '0'),
        evidence: output === channel ? 'channel' : 'claim',
        committed: Object.keys(output),
      };
      return Response.json({ output, proof });
    });
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const claims = await fetchHyperbeamResolve({ urls: [uri], immutable_signing_channel_ids: { [uri]: locator } });
    return claims[uri];
  }

  it('omits the unset release time of a legacy stream', async () => {
    const output = currentStream('unset-release');
    expect(output.value.release_time).toBe(2_147_483_647);
    const claim = await resolveLegacy({}, output);
    expect(claim.claim_id).toBe(output['claim-id']);
    expect(claim.value).not.toHaveProperty('release_time');
  });

  it.each(['valid', 'absent', 'renamed', 'wrong'])('checks separate signing channel evidence (%s)', async (mode) => {
    const stream = currentStream();
    const channel = stream['channel-evidence'];
    if (mode === 'absent') channel.missing = true;
    if (mode === 'renamed') channel['claim-name'] = '@changed';
    if (mode === 'wrong') stream['signing-channel-id'] = channel['claim-id'] = 'a'.repeat(40);
    const claim = await resolveLegacy({}, stream, true);
    if (mode === 'valid') expect(claim.signing_channel.name).toBe(channel['claim-name']);
    else expect(claim.error?.code).toBe('NOT_FOUND');
  });

  it('keeps the resolved channel transaction when its stream arrives later', async () => {
    const stream = await resolveLegacy({}, currentStream(), true);
    const { claim_id, immutable_id } = stream.signing_channel;
    const uri = 'lbry://immutable_' + immutable_id;
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const channel = (await fetchHyperbeamResolve({ urls: [uri] }))[uri];
    const { claimsReducer } = await import('../redux/reducers/claims');
    const { RESOLVE_URIS_SUCCESS } = await import('constants/action_types');
    const resolve = (resolveInfo: any) => ({ type: RESOLVE_URIS_SUCCESS, data: { resolveInfo } });
    const first = claimsReducer(undefined, resolve({ [uri]: { channel } }));
    const next = claimsReducer(first, resolve({ [stream.permanent_url]: { stream } }));
    const { txid, nout, outpoint, claim_op, amount, height, claim_sequence, address } = channel;
    expect(outpoint).toBe(`${txid}:${nout}`);
    const transaction = { txid, nout, outpoint, claim_op, amount, height, claim_sequence, address };
    expect(next.byId[claim_id]).toMatchObject(transaction);
    const batch = resolve({ [uri]: { channel }, [stream.permanent_url]: { stream } });
    expect(claimsReducer(undefined, batch).byId[claim_id]).toMatchObject(transaction);
    const another = { ...stream.signing_channel, immutable_id: upload };
    expect(claimsReducer(first, resolve({ [uri]: { channel: another } })).byId[claim_id].txid).toBeUndefined();
  });

  it('rejects a legacy output using a native claim ID', async () => {
    expect(await resolveLegacy({ 'claim-id': upload })).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it.each([{ signing_channel: { claim_id: profile } }, { reposted_claim: { signing_channel: { claim_id: profile } } }])(
    'discards nested native IDs in %o',
    async (fields) => {
      const claim = await resolveLegacy(fields);
      expect(claim.signing_channel.claim_id).toBe(currentStream()['signing-channel-id']);
      expect(claim.reposted_claim).toBeUndefined();
    }
  );

  it('keeps a legacy video when the name limit falls inside an emoji', async () => {
    const output = currentStream('emoji');
    const claim = await resolveLegacy({}, output, false, true);
    expect(claim.name).toBe(output['claim-name'].replace('--', '-').slice(0, -2));
  });

  it('rejects a missing legacy claim ID even with a nested commitment', async () => {
    const commitments = {
      [upload]: { 'commitment-device': 'lbry@1.0', 'native-id-type': 'outpoint', evidence: 'claim' },
    };
    const output = currentStream();
    delete output['claim-id'];
    const claim = await resolveLegacy({ data: { txid: output.txid, nout: 0, commitments } }, output, false, true);
    expect(claim.error.code).toBe('NOT_FOUND');
  });

  it('ignores verification markers supplied in legacy JSON', async () => {
    const hyperbeam = { commitment_verification: 'verified' };
    const claim = await resolveLegacy({
      hyperbeam,
      signing_channel: { claim_id: 'b'.repeat(40), hyperbeam },
    });
    expect(claim.claim_id).toBe(currentStream()['claim-id']);
    expect.soft(claim.hyperbeam.commitment_verification).toBeUndefined();
    expect(claim.signing_channel.hyperbeam?.commitment_verification).toBeUndefined();
  });

  it.each(['upload_id', 'upload-id'])('keeps a legacy %s out of the playlist and file cache', async (key) => {
    const claim = await resolveLegacy({
      hyperbeam: { [key]: upload },
    });
    const { selectUrlsForCollectionId } = await import('../redux/selectors/collections');
    const { selectFileInfoForUri } = await import('../redux/selectors/file_info');
    const uri = claim.permanent_url;
    const state = {
      claims: { byId: { [claim.claim_id]: claim }, claimsByUri: { [uri]: claim.claim_id } },
      collections: { builtin: { list: { items: [upload] } }, resolvedIds: ['list'] },
      fileInfo: {
        byOutpoint: { [upload]: { streaming_url: 'another' }, [claim.immutable_id]: { streaming_url: 'own' } },
      },
    };
    expect.soft(selectUrlsForCollectionId(state as any, 'list')).toEqual([]);
    expect.soft(selectFileInfoForUri(state, uri)).toEqual({ streaming_url: 'own' });
    expect(claim.hyperbeam[key]).toBeUndefined();
  });

  it('drops a second repost and a repost inside a channel', async () => {
    const nested = { reposted_claim: { claim_id: upload, permanent_url: 'lbry://immutable_' + upload } };
    const claim = await resolveLegacy({
      signing_channel: { claim_id: upload, ...nested },
      reposted_claim: { claim_id: 'c'.repeat(40), name: 'copy', ...nested },
    });
    expect(claim.signing_channel.claim_id).toBe(currentStream()['signing-channel-id']);
    expect(claim.signing_channel.reposted_claim).toBeUndefined();
    expect(claim.reposted_claim).toBeUndefined();
  });

  it('installs the embedded channel outpoint commitment as its immutable ID', async () => {
    const claim = await resolveLegacy({}, currentStream('embedded'));
    expect(claim.signing_channel.immutable_id).toBe('aUrA8SZ1JXRXNI6f5_G9-dw3lfAxaFpTqEG9FPm0puE');
  });

  it('rejects a path as a claim name in the claim-ID batch', async () => {
    const id = currentStream()['claim-id'];
    await resolveLegacy({ 'claim-id': id, 'claim-name': '@archive#b/movie' });
    const { fetchHyperbeamResolveClaimIds } = await import('./hyperbeam');
    expect((await fetchHyperbeamResolveClaimIds({ claim_ids: [id] })).items).toEqual([]);
  });

  it('keeps native links out of legacy claims and the URI map', async () => {
    const immutable = 'lbry://immutable_' + upload;
    const friendly = 'lbry://@creator#' + profile + '/movie';
    const urls = { 'permanent-url': immutable, 'canonical-url': friendly, 'short-url': immutable };
    const channel = { ...currentStream()['channel-evidence'], ...urls };
    const nested = {
      claim_id: 'c'.repeat(40),
      name: 'copy',
      permanent_url: immutable,
      canonical_url: friendly,
      hyperbeam: { immutable_id: upload },
    };
    const stream = await resolveLegacy({
      'channel-evidence': channel,
      reposted_claim: { ...nested, signing_channel: { ...nested, name: '@source' } },
      ...urls,
    });
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const uri = 'lbry://' + currentStream()['claim-name'];
    const mutable = (await fetchHyperbeamResolve({ urls: [uri] }))[uri];
    const { claimsReducer } = await import('../redux/reducers/claims');
    const { RESOLVE_URIS_SUCCESS } = await import('constants/action_types');
    for (const claim of [stream, mutable]) {
      expect(claim.signing_channel.claim_id).toBe(channel['claim-id']);
      const resolveInfo = { [uri]: { stream: claim } };
      const state = claimsReducer(undefined, { type: RESOLVE_URIS_SUCCESS, data: { resolveInfo } });
      expect.soft(state.claimsByUri[immutable]).toBeUndefined();
      expect.soft(state.claimsByUri[friendly]).toBeUndefined();
      expect(state.claimsByUri[uri]).toBe(claim.claim_id);
      for (const entry of [claim, claim.signing_channel, claim.reposted_claim, claim.reposted_claim?.signing_channel]) {
        if (!entry) continue;
        expect.soft([entry.canonical_url, entry.permanent_url, entry.short_url]).not.toContain(immutable);
        expect.soft([entry.canonical_url, entry.permanent_url, entry.short_url]).not.toContain(friendly);
        expect.soft(entry.hyperbeam?.immutable_id).not.toBe(upload);
      }
    }
  });

  it.each([
    ['fb', '1a'],
    ['FB', '1a'],
    ['fb', '1A'],
    ['cc', '1a'],
    ['fb', '2'],
  ])('builds its own links for projected prefixes %s/%s', async (prefix, streamPrefix) => {
    const output = currentStream();
    const channel = output['channel-evidence'];
    const url = `lbry://${channel['claim-name']}#${prefix}/${output['claim-name']}#${streamPrefix}`;
    const stream = await resolveLegacy({ 'short-url': url });
    const id = await lbryOutpointCommitmentId(output.txid, output.nout);
    expect(stream.short_url).toBe('lbry://immutable_' + id);
    expect(stream.permanent_url).toBe('lbry://immutable_' + id);
  });

  it.each([false, true])(
    'ignores a relabelled upload without a transaction (signed bytes available %s)',
    async (signed) => {
      const proof = {
        'commitment-device': 'lbry@1.0',
        'native-id-type': 'outpoint',
        'native-id': '0'.repeat(72),
        evidence: 'claim',
        committed: ['name', 'title'],
      };
      const output = { name: 'clip-mxm49uoh', title: 'Forged title' };
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
        if (url.includes('/outpoint?')) return Response.json({ output, proof });
        if (new URL(url).searchParams.get('read') !== upload) return new Response(null, { status: 404 });
        const accept = new Headers(options.headers).get('accept');
        requests.push(accept);
        if (accept === 'application/ans104')
          return signed ? new Response(fixture(upload)) : new Response(null, { status: 404 });
        return Response.json({ ...output, commitments: { [upload]: proof } });
      });
      const { fetchHyperbeamResolve } = await import('./hyperbeam');
      const uri = 'lbry://immutable_' + upload;
      const result = await fetchHyperbeamResolve({ urls: [uri] });
      expect(requests[0]).toBe('application/ans104');
      // The signed bytes decide. Here they are a retired record kind, not an
      // upload, and the relabelled output is never read.
      if (signed) expect(requests).toEqual(['application/ans104']);
      expect(result[uri]).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  );
});
