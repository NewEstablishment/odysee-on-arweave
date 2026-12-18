import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData, DataItem } from 'warp-arbundles';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';
import { uploadHls } from '../services/hlsUpload';
import { flatMessage } from './nativeWrite.mjs';
import {
  committerAddress,
  committerUri,
  type MessageReader,
  verifyMessage,
  verifyNativeMessage,
} from './nativeMessageVerification';
import { NATIVE_UPLOAD_TYPES, nativeUploadItem, normalizeNativeUpload } from './nativeUploads';
import { base64UrlToBytes, bytesToBase64Url } from './lbryClaim';
import { referenceInitMessage, referenceSetMessage } from './nativeReferences';
import { nativeCommentItem } from './nativeComments';
import { nativeChannelItem } from './nativeChannels';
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

  // The kernel's example in `hb_committer`.
  it('names the committer of an address by its DID label', () => {
    const address = 'kY9RAgTJEImkBpiKgVeXrsGV02T-D4dI3ZvSpnn7HSk';
    const uri = 'uri-did-ar-ky9ragtjeimkbpikgvexrsgv02t-d4di3zvspnn7hsk8xyj2kegg';
    expect(committerUri(address)).toBe(uri);
    expect(committerAddress(uri)).toBe(address);
    expect(committerAddress(committerUri('_'.repeat(43)))).toBe('_'.repeat(43));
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

// A stock node's replies through `~cache@1.0/read` for messages of each format
// that it serves by ID, signed on a local node or read from Arweave through
// it: to `application/ans104` (`.ans104`), `application/tx` (`.tx`) and `*/*`
// (`.http`, the whole response).
const FORMS = { 'application/ans104': 'ans104', 'application/tx': 'tx', '*/*': 'http' };

function recorded(id: string, form: string): Buffer | null {
  for (const name of [`${id}.${form}`, `${id}.${form}.gz`]) {
    const url = new URL(`../../tests/fixtures/native/${name}`, import.meta.url);
    if (existsSync(url)) return name.endsWith('.gz') ? gunzipSync(readFileSync(url)) : readFileSync(url);
  }
  return null;
}

// Serve the recorded replies, each passed through `change` first.
function recordedReader(reads: Array<string> = [], change = (_form: string, bytes: Buffer) => bytes): MessageReader {
  return async (id, accept) => {
    reads.push(accept);
    const form = FORMS[accept];
    const bytes = recorded(id, form) && change(form, recorded(id, form));
    if (!bytes) return new Response(null, { status: 404 });
    if (form !== 'http') return new Response(new Uint8Array(bytes));
    const end = bytes.indexOf('\r\n\r\n');
    const lines = bytes.subarray(0, end).toString('latin1').split('\r\n').slice(1);
    const headers = lines.map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]);
    return new Response(new Uint8Array(bytes.subarray(end + 4)), { headers: headers as Array<[string, string]> });
  };
}

function flipLast(bytes: Buffer): Buffer {
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  return changed;
}

function replace(form: string, from: string, to: string) {
  return (replyForm: string, bytes: Buffer) =>
    replyForm === form ? Buffer.from(bytes.toString('latin1').replace(from, to), 'latin1') : bytes;
}

function changeTx(change: (tx: Record<string, any>) => void) {
  return (form: string, bytes: Buffer) => {
    if (form !== 'tx') return bytes;
    const tx = JSON.parse(bytes.toString());
    change(tx);
    return Buffer.from(JSON.stringify(tx));
  };
}

describe('permaweb message verification', () => {
  const item = 'J-AF0M1g2Bysy2q60Hsm68RjTuTKbo3HV2wG3QiUhXE';
  const transaction = 'jXoWBMYSH0QJzA6vWC_y0ZS1gjJYbxsHZrZPNxa02Ro';
  const httpsig = '8E1Vv60rd-HFCPA5E3QDxHtt7WnBODU0fGq1BQFtO5g';
  const unsigned = 'RXTREv0ELsXxsU5PL5xQrp8HSD4KjAAyYQUNSk5ubzk';

  // Each committer as the node names it in the message's HTTP form. The owner
  // of a type 3 item is its account address: the SHA-256 of the compressed key.
  it.each([
    [
      'RSA',
      'B7xNgTYec34X2CrGUPGZHKAr9uGeUGL4n8FZwv8gB6c',
      'uri-did-ar-6cvmxrxrdqzeoqgwuxsthnthvdxl7vx8-3bwsyymaba5h0ggd9iw',
    ],
    [
      'Ed25519',
      'ypzf9ALeVu6rW4o0KOa3AUUzQFxExkEUee2ZPa2XD2M',
      'uri-did-ar-vb9zbq08cquqdkrsfahd-rnwbik89jvnrwvyr0tmxw42eokir9f4',
    ],
    // A type-3 owner is the account address of its key (`ownerAddress`).
    [
      'Ethereum',
      'SishpyoddOIDb7n5VaetK5QqDzrBVxIeZQBffDoGISU',
      'uri-did-pkh-eip155-1-0xb0eae8bc4e91803b07d612fa7b8c170486a1b3c1',
      'Uyc2l8K7kxNpddfku1dO-S9LHB2n_2t5fwB_EiHke84',
    ],
    [
      'Ethereum, from Arweave',
      item,
      'uri-did-pkh-eip155-1-0xa27b3ede035de132da35f115bb5614d421f3201f',
      'ncll1n3b4Cybh7Nz2DzXbdzg475HuVW7KImydEyb2Lg',
    ],
    [
      'Solana, from Arweave',
      'hXKqH_9rkYZ7LwvVps81uKNZd_i36WZjlp4Wnc5BkiE',
      'uri-did-pkh-solana-gguachp2fbtb4wwt5tmpcu6w5fga3wb1vqno4gsksxhz5df64lvrm',
    ],
    [
      'typed Ethereum',
      '9lLtZcFf6wZFxxQCbdZtdaRA1YrRXYzwUxq57Xry7BI',
      'uri-did-pkh-eip155-1-0x2c7536e3605d9c16a7a3d7b1898e529396a65c23',
    ],
  ])('verifies an ANS-104 item signed with %s from one read', async (_type, id, uri, owner?: string) => {
    const committer = committerAddress(uri);
    const reads = [];
    expect(await verifyMessage(id, { read: recordedReader(reads) })).toMatchObject({
      verified: true,
      format: 'ans104',
      committers: [committer],
      owner: owner || committer,
    });
    expect(reads).toEqual(['application/ans104']);
    const changed = recordedReader([], (form, bytes) => (form === 'ans104' ? flipLast(bytes) : bytes));
    expect(await verifyMessage(id, { read: changed })).toMatchObject({
      verified: false,
      format: 'ans104',
      committers: [],
    });
  });

  it.each([
    [
      'format 2 in one chunk, from Arweave',
      transaction,
      'uri-did-ar-wvzpvbiqae1bh80qtcqmuw552naovnbgqntikxnmzce1mzdr161k',
    ],
    [
      'format 1, from Arweave',
      'pKBTNMaseBz9BSi3IXTQb8Eny-3yMJPzDQkywfKq5nU',
      'uri-did-ar-c8g-ndqlkt1t-qxxmdnxzwdogv3iu84ybdc6las06a0fgcx9vz7k',
    ],
    [
      'two balanced chunks',
      'gWOwD01U79rOr1ertLPzTf5zCAnSm_VGDSdLS1DXLa0',
      'uri-did-ar-9y-jeptcr3zzkbspvwdr4zpidrpl6odlafzhpt29sm841owxlatc',
    ],
    [
      'a fixed-size last chunk',
      'pRATOOT-sfA0K8KXfbwEuDCw9-HLyGIT6DszjMBQzcQ',
      'uri-did-ar-0et-tbwtqs8be63x4yi8tldqgnvjhoxpqjw6oxgdvz4bve5hngz4',
    ],
    [
      'no empty last chunk',
      'vsmuBSAkXslzH8iY_RPknX4D0PrGJJC6Rv6rCSl0XFE',
      'uri-did-ar-1aaaxondyki1karbimejponiv-qctv0fknulmmejqvk4b9zjvy34',
    ],
  ])('verifies an Arweave transaction, %s, from its JSON', async (_kind, id, uri) => {
    const reads = [];
    const verified = await verifyMessage(id, { read: recordedReader(reads) });
    expect(verified).toMatchObject({ verified: true, format: 'tx', committers: [committerAddress(uri)] });
    expect(reads).toEqual(['application/ans104', '*/*', 'application/tx']);
    const tx = JSON.parse(recorded(id, 'tx').toString());
    expect(bytesToBase64Url(verified.rawData)).toBe(tx.data);
    const flip = (value: string) => bytesToBase64Url(flipLast(Buffer.from(base64UrlToBytes(value))));
    for (const change of [
      (fields: Record<string, any>) => (fields.tags[0].value = flip(fields.tags[0].value)),
      (fields: Record<string, any>) => (fields.data = flip(fields.data)),
      (fields: Record<string, any>) => (fields.reward = String(BigInt(fields.reward) + 1n)),
    ]) {
      const changed = await verifyMessage(id, { read: recordedReader([], changeTx(change)) });
      expect.soft(changed).toMatchObject({ verified: false, format: 'tx', committers: [] });
    }
  });

  it('does not verify an ECDSA transaction, whose signature recovers a key for any fields', async () => {
    const id = 'cSM9HVwnH0dC0HeJrhIqR37YRSqa89-3DPE3GJ6VTmU';
    expect(await verifyMessage(id, { read: recordedReader() })).toEqual({
      messageId: id,
      verified: false,
      format: 'tx',
      committers: [],
    });
  });

  it('verifies an HTTP message signature over its headers and body', async () => {
    const reads = [];
    const committer = committerAddress('uri-did-ar--t-5wy527gefcw282r00ecf3y-kxikmxjajeq5iyhescvef6usq8');
    expect(await verifyMessage(httpsig, { read: recordedReader(reads) })).toMatchObject({
      verified: true,
      format: 'httpsig',
      committers: [committer],
      payload: {
        'app-name': 'any-commitment-fixture',
        'content-type': 'text/plain',
        title: 'Any commitment: httpsig RSA',
        body: 'Signed as an HTTP message: httpsig RSA',
      },
    });
    expect(reads).toEqual(['application/ans104', '*/*']);
    for (const change of [
      replace('http', 'title: Any commitment: httpsig RSA', 'title: Any commitment: httpsig RSa'),
      (form: string, bytes: Buffer) => (form === 'http' ? flipLast(bytes) : bytes),
    ]) {
      const changed = await verifyMessage(httpsig, { read: recordedReader([], change) });
      expect.soft(changed).toEqual({ messageId: httpsig, verified: false, format: 'httpsig', committers: [] });
    }
  });

  it('reports an unsigned message as unsigned, and whether its ID is the ID of its fields', async () => {
    expect(await verifyMessage(unsigned, { read: recordedReader() })).toMatchObject({
      verified: false,
      format: 'unsigned',
      committers: [],
      idMatches: true,
      payload: { title: 'Any commitment: unsigned', body: 'Not signed by anyone: unsigned' },
    });
    for (const change of [
      replace('http', 'title: Any commitment: unsigned', 'title: Any commitment: unsignee'),
      (form: string, bytes: Buffer) => (form === 'http' ? flipLast(bytes) : bytes),
    ]) {
      const changed = await verifyMessage(unsigned, { read: recordedReader([], change) });
      expect.soft(changed).toEqual({
        messageId: unsigned,
        verified: false,
        format: 'unsigned',
        committers: [],
        idMatches: false,
      });
    }
  });

  it('gives the page signed messages of every format, and items alone without a reader', async () => {
    for (const id of [item, transaction, httpsig]) {
      expect.soft(await verifyNativeMessage(id, { read: recordedReader() })).toMatchObject({ messageId: id });
    }
    expect(await verifyNativeMessage(unsigned, { read: recordedReader() })).toBeNull();
    const loadItem = async (id: string) => new Uint8Array(recorded(id, 'ans104')).buffer;
    expect(await verifyNativeMessage(item, { loadItem })).toMatchObject({ messageId: item });
    expect(await verifyNativeMessage(transaction, { loadItem })).toBeNull();
  });
});

describe('native message writes', () => {
  const base = 'http://127.0.0.1:19524';
  const address = walletAddress(wallet);
  const dispatchFailed = vi.fn();
  const browser = walletSigner(base, { provider: 'wander', address }, dispatchFailed);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses exact links before asking the wallet to sign', async () => {
    const link = 'ao:' + upload;
    const request = vi.fn(() => {
      throw new Error('Unexpected wallet request');
    });
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('window', {
      arweaveWallet: {
        connect: request,
        getActiveAddress: request,
        getActivePublicKey: request,
        signDataItem: request,
        dispatch: request,
        decrypt: request,
      },
    });
    for (const key of ['body', 'title', 'description', 'Topic:tag']) {
      await expect.soft(browser.write((write) => write({ [key]: link }, 'message'))).rejects.toThrow('AO link');
    }
    expect(request).not.toHaveBeenCalled();
    expect(flatMessage({ body: 'See ' + link })).toEqual({ body: 'See ' + link });
  });

  it('signs one playlist topic for News and news, and a key per language, with a browser wallet', async () => {
    const file = readFileSync(new URL('../../tests/fixtures/native/frame.mp4', import.meta.url));
    const { playlist } = await uploadHls(new Blob([file]), async (pieces) => pieces.map(() => piece));
    const message = nativeUploadItem(
      { name: 'clip', media_type: 'video/mp4' },
      { playlist },
      { title: 'Clip', tags: ['News', 'news'], languages: ['fr', 'en'] }
    );
    const dispatch = vi.fn();
    vi.stubGlobal('window', {
      arweaveWallet: {
        connect: vi.fn(),
        getActiveAddress: () => address,
        getActivePublicKey: vi.fn(),
        async signDataItem({ data, tags }) {
          const item = createData(data, signer, { tags });
          await item.sign(signer);
          return item.getRaw();
        },
        dispatch,
        decrypt: vi.fn(),
      },
    });
    let bytes: Buffer;
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit = {}) => {
      bytes = Buffer.from(options.body as Uint8Array);
      const id = await new DataItem(bytes).id;
      return Response.json({ commitments: { [id]: { 'commitment-device': 'ans104@1.0' } } });
    });
    const id = await browser.write((write) => write(message, 'upload'));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatchFailed).not.toHaveBeenCalled();
    const tags = new DataItem(bytes).tags;
    expect.soft(tags.filter(({ name }) => /^topic:/i.test(name))).toHaveLength(1);
    expect.soft(tags.filter(({ name }) => /^languages?(:|$)/i.test(name))).toEqual([
      { name: 'Language:fr', value: 'fr' },
      { name: 'Language:en', value: 'en' },
    ]);
    expect.soft(tags.filter(({ name }) => ['Title', 'Type', 'Content-Type'].includes(name))).toEqual([
      { name: 'Content-Type', value: 'application/vnd.apple.mpegurl' },
      { name: 'Title', value: 'Clip' },
      { name: 'Type', value: 'video' },
    ]);
    const verified = await verify(bytes, id);
    expect(verified).toMatchObject({ payload: { 'topic:news': 'News', data: playlist } });
    expect(normalizeNativeUpload(verified.payload)).toMatchObject({
      content: { playlist },
      metadata: { languages: ['fr', 'en'] },
    });
  });
});

describe('native record display', () => {
  const target = 'LQ8rZ8vs-t6QM8qwZFTr5O9PrUHCSLHZG3qjNEox7-Q';

  beforeEach(() => {
    vi.stubGlobal('window', {
      location: new URL('http://127.0.0.1:19523'),
      navigator: { language: 'en' },
      history: {},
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
        ...fields,
      },
      '',
      key
    );
    const init = referenceInitMessage(item.id, timestamp ?? 0);
    if (timestamp === undefined) delete init.timestamp;
    return { item, reference: await signed(init, '', key) };
  }

  // A channel: a profile item and a reference init by the same signer.
  async function channelOf(name: string, key = signer, fields: Record<string, string> = {}, data = '') {
    const item = await signed({ type: 'channel', name, ...fields }, data, key);
    return { item, reference: await signed(referenceInitMessage(item.id, 1000), '', key) };
  }

  // Discovery answers with the given IDs, or `ids` filtered by selectors. The
  // signed-in account's wallet answers for `owner`.
  function serve(items: Array<Signed>, ids: string[] | null = items.map((item) => item.id), owner?: string) {
    const unused = vi.fn(() => Promise.reject(new Error('Unexpected wallet request')));
    (window as any).arweaveWallet = {
      connect: unused,
      getActiveAddress: async () => owner,
      getActivePublicKey: unused,
      signDataItem: unused,
      dispatch: unused,
      decrypt: unused,
    };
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
      const item = items.find((entry) => entry.id === searchParams.get('read'));
      return item ? new Response(new Uint8Array(item.bytes)) : new Response(null, { status: 404 });
    });
  }

  it('shows other signed kinds only as themselves, in immutable resolution and search', async () => {
    const fields = { 'claim-id': upload };
    const message = { ...fields, schema: 'odysee-comment@1.0', type: 'comment', 'ao-data-key': 'body' };
    const body = JSON.stringify({ title: 'Forged by a comment', signing_channel: { name: '@official' } });
    const listed = await uploaded({});
    const channel = await channelOf('listed');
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
      signed({ type: 'channel', name: 'unreferenced' }),
      signed(referenceInitMessage(channel.item.id, 1), '', other),
    ]);
    const items = [...wrong, listed.item, listed.reference, channel.item, channel.reference];
    serve(
      items,
      items.map((item) => item.id)
    );
    const { fetchHyperbeamResolve, fetchHyperbeamSearch } = await import('./hyperbeam');
    const urls = wrong.map(({ id }) => 'lbry://immutable_' + id);
    const result = await fetchHyperbeamResolve({ urls });
    // Every verified message shows by its own ID and fields, never as the
    // upload or channel it names, nor with what its body claims. A reference
    // shows its head's fields under its own ID. A reference whose head its
    // authority did not sign shows nothing.
    const shown = wrong.filter((_, index) => index !== 7 && index !== 10);
    for (const { id } of shown) {
      const claim = result['lbry://immutable_' + id];
      expect.soft(claim).toMatchObject({ claim_id: id, hyperbeam: { commitment_verification: 'verified' } });
      expect.soft(claim.signing_channel).toBeUndefined();
      expect.soft(claim.hyperbeam.reference_id).toBeUndefined();
      expect.soft(claim.value.title).not.toBe('Forged by a comment');
    }
    expect(result[urls[2]].value.title).toBe('Forged by a bare record');
    expect(result[urls[4]].value.title).toBe('No media');
    expect(result[urls[6]].value.title).toBe(wrong[6].id);
    for (const uri of [urls[7], urls[10]]) expect.soft(result[uri]?.error?.code).toBe('NOT_FOUND');
    // Search lists what has a title, each upload and channel once at its head.
    const search = await fetchHyperbeamSearch({ page_size: 20 });
    expect(search.items.map((claim) => claim.claim_id)).toEqual([
      ...[2, 3, 4, 5, 8, 9].map((index) => wrong[index].id),
      listed.reference.id,
      channel.reference.id,
    ]);
  });

  it('shows the reference head for every ID of an upload and ignores embedded claim fields', async () => {
    const body = JSON.stringify({ title: 'Injected', signing_channel: { name: '@official' } });
    const channel = await channelOf('author', signer, { claim_id: upload, 'ao-data-key': 'body' }, body);
    const injected = { 'claim-id': upload, claim_id: 'a'.repeat(40), value_type: 'channel', 'signing-channel': 'x' };
    const { item, reference } = await uploaded(
      { ...injected, Title: 'Original', 'channel-id': channel.reference.id, Topic: 'one' },
      1000
    );
    const edit = await signed({ ...item.fields, title: 'Edited', 'channel-id': channel.reference.id });
    const set = await signed(referenceSetMessage(reference.id, edit.id, 2000));
    const foreign = await signed(
      referenceSetMessage(reference.id, item.id, 3000),
      '',
      new ArweaveSigner(generateWallet())
    );
    const unreferenced = await signed({ ...item.fields, title: 'Never published' });
    serve([channel.item, channel.reference, item, reference, edit, set, foreign, unreferenced]);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const ids = [reference, item, edit, set, channel.item, unreferenced].map(({ id }) => id);
    const urls = ids.map((id) => 'lbry://immutable_' + id);
    const result = await fetchHyperbeamResolve({ urls });
    for (const url of urls.slice(0, 4)) {
      expect.soft(result[url]).toMatchObject({
        claim_id: reference.id,
        immutable_id: reference.id,
        canonical_url: 'lbry://immutable_' + reference.id,
        value_type: 'stream',
        value: { title: 'Edited' },
        signing_channel: { claim_id: channel.reference.id, name: '@author' },
        hyperbeam: { reference_id: reference.id, item_id: edit.id, commitment_verification: 'verified' },
      });
    }
    expect(result[urls[4]]).toMatchObject({
      claim_id: channel.reference.id,
      value_type: 'channel',
      name: '@author',
      hyperbeam: { reference_id: channel.reference.id, item_id: channel.item.id },
    });
    // An item no reference names shows only as itself.
    expect(result[urls[5]]).toMatchObject({ claim_id: unreferenced.id, value: { title: 'Never published' } });
    expect(result[urls[5]].signing_channel).toBeUndefined();
    expect(result[urls[5]].hyperbeam.reference_id).toBeUndefined();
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
    // Its own bytes only: one read by ID, its ANS-104 form, then the
    // reference's sets and the item it names.
    expect(requests.mock.calls.map(([url]) => (url as string).replace(window.location.origin, ''))).toEqual([
      '/~cache@1.0/read?read=' + reference.id,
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
    const { item: profile, reference: channel } = await channelOf('creator');
    const elsewhere = await channelOf('elsewhere');
    const own = await uploaded({ 'channel-id': channel.id });
    const other = await uploaded({ 'channel-id': elsewhere.reference.id });
    const foreign = await uploaded({ 'channel-id': channel.id }, 1, new ArweaveSigner(generateWallet()));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'hyperbeam-account'
          ? JSON.stringify({ name: 'creator', id: channel.id, wallet: { provider: 'wander', address: channel.owner } })
          : null,
    });
    const items = [
      profile,
      channel,
      elsewhere.item,
      elsewhere.reference,
      own.item,
      own.reference,
      other.item,
      other.reference,
      foreign.item,
      foreign.reference,
    ];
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
    serve([profile, channel], null, channel.owner);
    const failed = await fetchHyperbeamChannelListMine();
    expect.soft(failed.items[0].meta).not.toHaveProperty('claims_in_channel');
    const retained = claimsReducer(previous, { ...action, data: { claims: failed.items } });
    expect.soft(retained.byId[channel.id].meta.claims_in_channel).toBe(1);
    serve([profile, channel], [profile.id, channel.id], channel.owner);
    const refresh = await fetchHyperbeamChannelListMine();
    const next = claimsReducer(retained, { ...action, data: { claims: refresh.items } });
    expect(next.byId[channel.id].meta.claims_in_channel).toBe(0);
  });

  it("lists a channel's uploads by the channel-id their items sign and their signer, and channels by their type", async () => {
    // The channel and its upload as the page writes them.
    const profile = await signed(nativeChannelItem('creator'));
    const channel = await signed(referenceInitMessage(profile.id, 1000));
    const written = await signed(
      flatMessage(
        nativeUploadItem(
          { name: 'movie', media_type: 'video/mp4', channel_id: channel.id },
          { data_id: piece },
          { title: 'Movie' }
        )
      )
    );
    const own = { item: written, reference: await signed(referenceInitMessage(written.id, 0)) };
    const elsewhere = await channelOf('elsewhere');
    const other = await uploaded({ 'channel-id': elsewhere.reference.id });
    const foreign = await uploaded({ 'channel-id': channel.id }, 1, new ArweaveSigner(generateWallet()));
    const bare = await signed({ Title: 'Names the channel', 'channel-id': channel.id });
    const items = [profile, channel, elsewhere.item, elsewhere.reference, own, other, foreign]
      .flatMap((entry) => ('reference' in entry ? [entry.item, entry.reference] : [entry]))
      .concat(bare);
    serve(items);
    // The index answers with the signed items that hold every pair of `where`
    // and some pair of each `any` object, and whose committer URI is `signer`.
    // A dishonest index ignores `signer`.
    const node = globalThis.fetch;
    const requests: Array<Record<string, any>> = [];
    let honest = true;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      if (!url.endsWith('/~search-index@1.0/query')) return node(url, options);
      const request = JSON.parse(options.body as string);
      const where = JSON.parse(request.where || '{}');
      const any: Array<Record<string, any>> = JSON.parse(request.any || '[]');
      requests.push({ where, any, signer: request.signer });
      const holds =
        (item: Signed) =>
        ([key, value]: [string, any]) =>
          [value].flat().includes(item.fields?.[key]);
      const matches = (item: Signed) =>
        (!honest || !request.signer || committerUri(item.owner) === request.signer) &&
        Object.entries(where).every(holds(item)) &&
        any.every((object) => Object.entries(object).some(holds(item)));
      return Response.json({ ids: items.filter(matches).map(({ id }) => id) });
    });
    const { fetchHyperbeamSearch } = await import('./hyperbeam');
    const list = () => fetchHyperbeamSearch({ channel: `lbry://@creator#${channel.id}`, page_size: 20 });
    const listed = await list();
    expect(requests).toEqual([
      { where: { 'channel-id': channel.id }, any: [expect.any(Object)], signer: committerUri(channel.owner) },
    ]);
    // Only the channel owner's upload: not another wallet's upload or item
    // that names the channel.
    expect(listed.items.map((claim) => claim.claim_id)).toEqual([own.reference.id]);
    expect(listed.items[0].signing_channel).toMatchObject({ claim_id: channel.id, name: '@creator' });
    // The page still checks each hit's channel.
    honest = false;
    expect((await list()).items.map((claim) => claim.claim_id)).toEqual([own.reference.id]);
    // A channel listing finds the channels by their profile items.
    const channels = await fetchHyperbeamSearch({ claim_type: 'channel', page_size: 20 } as any);
    expect(channels.items.map((claim) => [claim.claim_id, claim.value_type])).toEqual([
      [channel.id, 'channel'],
      [elsewhere.reference.id, 'channel'],
    ]);
  });

  // A comment: an item and a reference init by the same signer.
  async function commented(comment: Record<string, any>, extra: Record<string, string> = {}, key = signer) {
    const { body, ...fields } = nativeCommentItem(comment as any);
    const item = await signed({ ...fields, ...extra, 'ao-data-key': 'body' }, body, key);
    return { item, reference: await signed(referenceInitMessage(item.id, 2000), '', key) };
  }

  it('uses only the verified channel for the comment author', async () => {
    const channel = await channelOf('viewer');
    const { item, reference } = await commented({ target, author: channel.reference.id, body: 'Hello' });
    serve([channel.item, channel.reference, item, reference]);
    const { fetchHyperbeamCommentList } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      comment_id: reference.id,
      comment: 'Hello',
      timestamp: 2,
      channel_id: channel.reference.id,
      channel_name: 'viewer',
      channel_url: 'lbry://@viewer#' + channel.reference.id,
    });
  });

  it('ignores author-supplied channel fields and reply counts when the channel does not match', async () => {
    const channel = await channelOf('viewer', new ArweaveSigner(generateWallet()));
    const { item, reference } = await commented(
      { target, author: channel.reference.id, body: 'Genuine comment', mentioned_channels: [{ claimId: target }] },
      {
        'profile-name': 'viewer',
        'channel-name': 'claimed',
        'channel-id': channel.reference.id,
        'channel-url': 'lbry://@claimed#' + channel.reference.id,
        replies: '50',
      }
    );
    serve([channel.item, channel.reference, item, reference]);
    const { fetchHyperbeamCommentList, fetchHyperbeamCommentById } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    const comment = list.items[0];
    expect(comment.comment).toBe('Genuine comment');
    expect(comment.mentioned_channels).toEqual([{ claimId: target }]);
    expect(comment.channel_name).toBeUndefined();
    expect(comment.channel_id).toBeUndefined();
    expect(comment.channel_url).toBeUndefined();
    expect(comment.replies).toBe(0);
    const direct = await fetchHyperbeamCommentById({ comment_id: reference.id });
    expect(direct.item.replies).toBe(0);
  });

  it('shows a comment at its head, keeps its place and hides it once deleted', async () => {
    const channel = await channelOf('viewer');
    const author = channel.reference.id;
    const { item, reference } = await commented({ target, author, body: 'First' });
    const edit = await commented({ target, author, body: 'Edited' });
    const set = await signed(referenceSetMessage(reference.id, edit.item.id, 3000));
    const moved = await commented({ target: upload, author, body: 'Moved' });
    const reply = await commented({ target, parent_id: reference.id, author, body: 'Reply' });
    const items = [channel.item, channel.reference, item, reference, edit.item, set, reply.item, reply.reference];
    serve(items);
    let { fetchHyperbeamCommentList } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ comment_id: reference.id, comment: 'Edited', timestamp: 2, updated_at: 3 });
    expect(list.items[0].replies).toBe(1);

    // A set to an item elsewhere is not an edit.
    const away = await signed(referenceSetMessage(reference.id, moved.item.id, 4000));
    serve([...items, moved.item, away]);
    vi.resetModules();
    ({ fetchHyperbeamCommentList } = await import('./hyperbeam'));
    expect((await fetchHyperbeamCommentList({ claim_id: target })).items).toEqual([]);

    // A delete is a set to a tombstone; its replies go with it.
    const tombstone = await signed({ state: 'deleted', 'reference-id': reference.id });
    const deletion = await signed(referenceSetMessage(reference.id, tombstone.id, 4000));
    serve([...items, tombstone, deletion]);
    vi.resetModules();
    ({ fetchHyperbeamCommentList } = await import('./hyperbeam'));
    const deleted = await fetchHyperbeamCommentList({ claim_id: target });
    expect(deleted.items).toEqual([]);
    expect(deleted.total_items).toBe(0);
  });

  it('requires the signed name even when discovery and JSON agree on a different name', async () => {
    const { item, reference } = await uploaded({ name: 'clip-mxm49uoh', Title: 'Candidate mxm49uoh' });
    // Discovery answers every name with the upload.
    serve([item, reference]);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const urls = ['lbry://clip-mxm49uoh', 'lbry://wrong-name'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].name).toBe('clip-mxm49uoh');
    expect(claims[urls[0]].value.title).toBe('Candidate mxm49uoh');
    expect(claims[urls[1]]).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('resolves a shared upload name only under its verified channel', async () => {
    const other = new ArweaveSigner(generateWallet());
    const { item: firstItem, reference: first } = await channelOf('first');
    const { item: secondItem, reference: second } = await channelOf('second', other);
    const a = await uploaded({ 'channel-id': first.id }, 1000);
    const b = await uploaded({ 'channel-id': second.id }, 3000, other);
    const foreign = await uploaded({ 'channel-id': first.id }, 2000, other);
    const items = [
      firstItem,
      first,
      secondItem,
      second,
      a.item,
      a.reference,
      b.item,
      b.reference,
      foreign.item,
      foreign.reference,
    ];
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

  it.each([false, true])(
    'ignores a relabelled upload that is not its transaction (signed bytes available %s)',
    async (signed) => {
      const forged = new TextEncoder().encode(JSON.stringify({ name: 'clip-mxm49uoh', title: 'Forged title' }));
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
        const { pathname, searchParams } = new URL(url);
        if (searchParams.get('read') !== upload) return new Response(null, { status: 404 });
        const accept = new Headers(options.headers).get('accept');
        requests.push(accept || pathname);
        if (accept === 'application/ans104')
          return signed ? new Response(fixture(upload)) : new Response(null, { status: 404 });
        return new Response(forged);
      });
      const { fetchHyperbeamResolve } = await import('./hyperbeam');
      const uri = 'lbry://immutable_' + upload;
      const result = await fetchHyperbeamResolve({ urls: [uri] });
      // One read by ID names no LBRY commitment, so the signed bytes decide.
      // Here they are a retired record kind, not an upload, which shows as
      // itself. Without them the verifier reads the HTTP form, which names no
      // commitment, and the message shows unverified, by its ID: the
      // relabelled body never names it.
      expect(requests).toEqual(
        signed ? ['/~cache@1.0/read', 'application/ans104'] : ['/~cache@1.0/read', 'application/ans104', '*/*']
      );
      expect(result[uri]).toMatchObject({
        claim_id: upload,
        value: { title: signed ? 'Candidate mxm49uoh' : upload },
        hyperbeam: { commitment_verification: signed ? 'verified' : 'unverified' },
      });
      expect(result[uri].hyperbeam.reference_id).toBeUndefined();
    }
  );
});

describe('saved accounts', () => {
  beforeEach(() =>
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19523'), navigator: { language: 'en' } })
  );
  afterEach(() => vi.unstubAllGlobals());

  it('forgets an account saved without the wallet that signs for it', async () => {
    const saved = new Map([
      ['hyperbeam-account', JSON.stringify({ name: 'gateway', id: comment })],
      ['hyperbeam-account-saved', JSON.stringify({ name: 'gateway', id: comment })],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      removeItem: (key: string) => saved.delete(key),
    });
    const { getHyperbeamAccount, isHyperbeamSignedIn } = await import('./hyperbeamAccount');
    expect(getHyperbeamAccount()).toBeNull();
    expect(isHyperbeamSignedIn()).toBe(false);
    expect(saved.has('hyperbeam-account')).toBe(false);
    const kept = { provider: 'permaweb', address: walletAddress(wallet) };
    saved.set('hyperbeam-account', JSON.stringify({ name: 'kept', id: comment, wallet: kept }));
    expect(getHyperbeamAccount()).toEqual({ name: 'kept', id: comment, wallet: kept });
  });

  it('offers the legacy move only with an Odysee session and no wallet the user signed in with', async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      removeItem: (key: string) => saved.delete(key),
    });
    const { offerLegacyMigration } = await import('./legacyMigration');
    vi.stubGlobal('document', { cookie: '' });
    expect(offerLegacyMigration()).toBe(false);
    vi.stubGlobal('document', { cookie: 'auth_token=legacy' });
    expect(offerLegacyMigration()).toBe(true);
    const kept = { provider: 'web', address: walletAddress(wallet) };
    saved.set('hyperbeam-account-saved', JSON.stringify({ name: 'kept', id: comment, wallet: kept }));
    expect(offerLegacyMigration()).toBe(false);
    saved.delete('hyperbeam-account-saved');
    saved.set('hyperbeam-account', JSON.stringify({ name: 'kept', id: comment, wallet: kept }));
    expect(offerLegacyMigration()).toBe(false);
  });
});
