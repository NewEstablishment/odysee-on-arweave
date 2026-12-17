import { expect, type APIRequestContext } from '@playwright/test';
import { GATEWAY_WALLET_PATH } from '../../../ui/util/nativeWrite.mjs';
import { writeMessage } from '../../scripts/stock-writes.mjs';
import { referenceInitMessage } from '../../../ui/util/nativeReferences';
import { nativeUploadItem, type NativeUploadMetadata, type NativeUploadSource } from '../../../ui/util/nativeUploads';
import { nativeChannelItem } from '../../../ui/util/nativeChannels';
import { nativeCommentItem, type NativeComment } from '../../../ui/util/nativeComments';

export async function writeFixture(
  request: APIRequestContext,
  origin: string,
  payload: Record<string, unknown> | Buffer
) {
  // Playwright's API client omits Secure cookies on loopback HTTP. Use this
  // context's Gateway Wallet for every seed, including the ones after signup.
  const { hostname } = new URL(origin);
  const wallet = async () =>
    (await request.storageState()).cookies.filter(
      ({ domain, name }) => domain === hostname && /^(wallet|secret)-/.test(name)
    );
  let cookies = await wallet();
  if (!cookies.some(({ name }) => name.startsWith('wallet-'))) {
    expect((await request.get(origin + GATEWAY_WALLET_PATH)).ok()).toBe(true);
    cookies = await wallet();
  }
  const cookie = cookies.map(({ name, value }) => name + '=' + value).join('; ');
  expect(cookie).toBeTruthy();
  const message = Buffer.isBuffer(payload) ? new Blob([new Uint8Array(payload)], { type: 'video/mp4' }) : payload;
  return (await writeMessage(origin, message, cookie)).id;
}

// An upload as the page writes one: an ANS-110 item naming stored bytes,
// and a reference@1.0 init whose value is that item. The init is its ID.
export async function writeUploadFixture(
  request: APIRequestContext,
  origin: string,
  source: NativeUploadSource,
  metadata: NativeUploadMetadata,
  bytes: string,
  timestamp = Date.now()
) {
  const content = { data_id: bytes, streaming_url: `/~cache@1.0/read/body?read=${bytes}` };
  const item = await writeFixture(request, origin, nativeUploadItem(source, content, metadata));
  return { item, reference: await writeFixture(request, origin, referenceInitMessage(item, timestamp)) };
}

// A channel as the page writes one: a profile item and a reference@1.0 init
// whose value is that item. The init is its ID.
export async function writeChannelFixture(request: APIRequestContext, origin: string, name: string) {
  const item = await writeFixture(request, origin, nativeChannelItem(name));
  return { item, reference: await writeFixture(request, origin, referenceInitMessage(item, Date.now())) };
}

// A comment as the page writes one: its item and a reference@1.0 init.
export async function writeCommentFixture(request: APIRequestContext, origin: string, comment: NativeComment) {
  const item = await writeFixture(request, origin, nativeCommentItem(comment));
  return { item, reference: await writeFixture(request, origin, referenceInitMessage(item, Date.now())) };
}
