import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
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
