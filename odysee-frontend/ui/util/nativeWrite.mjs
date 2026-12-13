export const GATEWAY_WALLET_PATH = '/~secret@1.0/generate?persist=client';
const commit = '/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0';
export const NATIVE_WRITE_PATH = commit + '&cache-control=no-cache,store';
export const SIGN_ITEM_PATH = commit + '&cache-control=no-cache,no-store';
export const BUNDLE_ITEM_PATH = '/~bundler@1.0/tx';
export const STORE_ITEM_PATH = '/~ans104@1.0/deserialize&cache-control=no-cache,store';
export const STORE_VIDEO_PATH = STORE_ITEM_PATH + '/id&committers=all';
export const BYTE_WRITE_PATH = NATIVE_WRITE_PATH + '/id&committers=all';

export function bytePayload(blob) {
  const body = new FormData();
  body.append('payload', blob, 'data');
  return body;
}
