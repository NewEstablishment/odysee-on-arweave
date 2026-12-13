import { expect, type APIRequestContext } from '@playwright/test';
import { GATEWAY_WALLET_PATH, NATIVE_WRITE_PATH, BYTE_WRITE_PATH } from '../../../ui/util/nativeWrite.mjs';
import { nativeWriteId } from '../../../ui/util/nativeMessageVerification';

export async function writeFixture(
  request: APIRequestContext,
  origin: string,
  payload: Record<string, unknown> | Buffer
) {
  const { cookies } = await request.storageState();
  if (!cookies.some((cookie) => cookie.name.startsWith('wallet-'))) {
    expect((await request.get(origin + GATEWAY_WALLET_PATH)).ok()).toBe(true);
  }
  const media = Buffer.isBuffer(payload);
  const response = await request.post(origin + (media ? BYTE_WRITE_PATH : NATIVE_WRITE_PATH), {
    headers: { accept: 'application/json', 'accept-bundle': 'true' },
    ...(media
      ? { multipart: { payload: { name: 'data', mimeType: 'video/mp4', buffer: payload } } }
      : { data: { payload } }),
  });
  expect(response.ok()).toBe(true);
  const signed = await response.json();
  const id = media ? signed.body : nativeWriteId(signed);
  expect(id).toMatch(/^[\w-]{43}$/);
  return id;
}
