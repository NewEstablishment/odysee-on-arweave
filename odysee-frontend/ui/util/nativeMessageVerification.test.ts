import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { ArweaveSigner, createData, DataItem } from 'warp-arbundles';
import { generateWallet } from '../../build/arweave-manifest.mjs';
import { flatMessage } from './nativeWrite.mjs';
import { verifyNativeMessage } from './nativeMessageVerification';

// Original ANS-104 responses from the local test nodes.
const comment = '0cSdwT1mSQTNNE1DgWBC8Fib76tG5-R9XTxGThQzU_g';
const upload = 'C3g0uJdC0uduyhaD9PnWj-daeBlOM0403dUSBP-jChI';
const piece = 'VPj0W7xQBDFe_mgjOFZxY4XYhHFFFhdtlK8kj0kS7y0';
const signer = new ArweaveSigner(generateWallet());

async function sign(fields: Record<string, string>, data: Uint8Array | string = '') {
  const tags = Object.entries(fields).map(([name, value]) => ({ name, value }));
  const item = createData(data, signer, { tags });
  await item.sign(signer);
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

  it('keeps signed scalars and omits linked fields', async () => {
    const verified = await verify(fixture(upload), upload);
    expect(verified).toMatchObject({
      owner: 'gKaXpEF3RVoG1ylnaDIW1GCk1uEYKDQqRQsotmn73-g',
      payload: { title: 'Candidate mxlreqty', timestamp: 1797161262 },
    });
    expect(verified.payload).not.toHaveProperty('tags');
    expect(verified.payload).not.toHaveProperty('languages');
  });

  it('omits unknown links instead of displaying their IDs', async () => {
    const { id, bytes } = await sign({ title: 'Test', items: 'ao:' + comment, meta: 'ao:' + upload });
    expect((await verify(bytes, id)).payload).toEqual({ title: 'Test' });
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

describe('native record display', () => {
  const profile = 'Qa0Au9iRIvRa2MwtxdddcPTv2wSXEmlGLkK9-HQMyfY';
  const target = 'LQ8rZ8vs-t6QM8qwZFTr5O9PrUHCSLHZG3qjNEox7-Q';
  let record: { id: string; bytes: Uint8Array };

  beforeEach(() => {
    record = { id: comment, bytes: fixture(comment) };
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19523') });
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/~query@1.0/only') {
        const { schema } = JSON.parse(options.body as string);
        return Response.json(schema === 'odysee-upload@1.0' ? [upload] : [record.id]);
      }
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
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const urls = ['lbry://clip-mxlreqty', 'lbry://wrong-name'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].name).toBe('clip-mxlreqty');
    expect(claims[urls[0]].value.title).toBe('Candidate mxlreqty');
    expect(claims[urls[1]]).toMatchObject({ error: { code: 'NOT_FOUND' } });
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
      const output = { name: 'clip-mxlreqty', title: 'Forged title' };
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
      if (signed) {
        expect(result[uri].value.title).toBe('Candidate mxlreqty');
        expect(requests).toEqual(['application/ans104']);
      } else expect(result[uri]).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  );
});
