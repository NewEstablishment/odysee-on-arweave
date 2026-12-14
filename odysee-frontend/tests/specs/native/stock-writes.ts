import { expect, type APIRequestContext } from '@playwright/test';
import { GATEWAY_WALLET_PATH } from '../../../ui/util/nativeWrite.mjs';
import { writeMessage } from '../../scripts/stock-writes.mjs';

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
