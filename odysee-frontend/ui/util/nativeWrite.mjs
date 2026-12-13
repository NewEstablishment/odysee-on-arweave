export const GATEWAY_WALLET_PATH = '/~secret@1.0/generate?persist=client';
export const NATIVE_WRITE_PATH =
  '/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store';

export const BYTE_WRITE_PATH = NATIVE_WRITE_PATH + '/id&committers=all';

export function bytePayload(blob) {
  const body = new FormData();
  body.append('payload', blob, 'data');
  return body;
}
