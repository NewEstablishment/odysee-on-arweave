import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { DataItem } from 'warp-arbundles';
import { verifyNativeMessage } from './nativeMessageVerification';

// Original ANS-104 responses from the local candidate.
const comment = '0cSdwT1mSQTNNE1DgWBC8Fib76tG5-R9XTxGThQzU_g';
const upload = 'C3g0uJdC0uduyhaD9PnWj-daeBlOM0403dUSBP-jChI';

function fixture(id: string) {
  return readFileSync(new URL(`../../tests/fixtures/native/${id}.ans104`, import.meta.url));
}

function verify(bytes: Uint8Array | null, id = comment, payload?: Record<string, any>) {
  return verifyNativeMessage(id, {
    loadItem: async () => bytes && new Uint8Array(bytes).buffer,
    loadPayload: async () => payload,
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

  it('ignores a changed title alongside valid Gateway list preimages', async () => {
    const supplied = { title: 'Changed', tags: [], languages: ['en'] };
    expect(await verify(fixture(upload), upload, supplied)).toMatchObject({
      owner: 'gKaXpEF3RVoG1ylnaDIW1GCk1uEYKDQqRQsotmn73-g',
      payload: { title: 'Candidate mxlreqty', tags: [], languages: ['en'], timestamp: 1797161262 },
    });
  });

  it('rejects a list that does not match its signed link', async () => {
    expect(await verify(fixture(upload), upload, { languages: ['fr'] })).toBeNull();
  });

  it('requires the original bytes even when a payload is available', async () => {
    expect(await verify(null, comment, { body: 'Watching mxlrrqmi' })).toBeNull();
  });
});

describe('native record display', () => {
  const profile = 'Qa0Au9iRIvRa2MwtxdddcPTv2wSXEmlGLkK9-HQMyfY';
  const target = 'LQ8rZ8vs-t6QM8qwZFTr5O9PrUHCSLHZG3qjNEox7-Q';

  beforeEach(() => {
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19523') });
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/~query@1.0/only') {
        const { schema } = JSON.parse(options.body as string);
        return Response.json(schema === 'odysee-upload@1.0' ? [upload] : [comment]);
      }
      const id = searchParams.get('read');
      if (!id || ![upload, comment, profile].includes(id)) return new Response(null, { status: 404 });
      return new Headers(options.headers).get('accept') === 'application/ans104'
        ? new Response(fixture(id))
        : Response.json({ name: 'wrong-name', languages: ['en'] });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    // Exercise the projection with fields a comment author can choose.
    const verifier = await import('./nativeMessageVerification');
    const verifyItem = verifier.verifyNativeMessage;
    vi.spyOn(verifier, 'verifyNativeMessage').mockImplementation(async (id, dependencies) => {
      const item = await verifyItem(id, dependencies);
      if (id === comment) {
        Object.assign(item.payload, {
          'profile-name': 'different',
          'channel-name': 'claimed',
          'channel-id': profile,
          'channel-url': 'lbry://@claimed#' + profile,
          replies: 50,
        });
      }
      return item;
    });
    const { fetchHyperbeamCommentList, fetchHyperbeamCommentById } = await import('./hyperbeam');
    const list = await fetchHyperbeamCommentList({ claim_id: target });
    const item = list.items[0];
    expect(item.channel_name).toBeUndefined();
    expect(item.channel_id).toBeUndefined();
    expect(item.channel_url).toBeUndefined();
    expect(item.replies).toBe(0);
    const direct = await fetchHyperbeamCommentById({ comment_id: comment });
    expect(direct.item.replies).toBe(0);
  });

  it('requires the signed name even when discovery and JSON agree on a different name', async () => {
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const urls = ['lbry://clip-mxlreqty', 'lbry://wrong-name'];
    const claims = await fetchHyperbeamResolve({ urls });
    expect(claims[urls[0]].name).toBe('clip-mxlreqty');
    expect(claims[urls[1]]).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});
