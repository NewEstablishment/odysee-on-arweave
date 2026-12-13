export const GATEWAY_WALLET_PATH = '/~secret@1.0/generate?persist=client';
const commit = '/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0';
export const NATIVE_WRITE_PATH = commit + '&cache-control=no-cache,store';
export const SIGN_ITEM_PATH = commit + '&cache-control=no-cache,no-store';
export const STORE_ITEM_PATH = '/~ans104@1.0/deserialize&cache-control=no-cache,store';
export const STORE_VIDEO_PATH = STORE_ITEM_PATH + '/id&committers=all';
export const BYTE_WRITE_PATH = NATIVE_WRITE_PATH + '/id&committers=all';

export function bundleItemPath(bundler) {
  // The HTTP header keeps the bytes opaque on ingress. The query sets the relay's outgoing type.
  const target = encodeURIComponent(bundler + '/~bundler@1.0/tx');
  return `/~relay@1.0/call?relay-path=${target}&relay-method=POST&content-type=application%2Fans104`;
}

export function isMessageLink(value) {
  return typeof value === 'string' && /^ao:[\w-]{43}$/.test(value);
}

// Sign structured fields as JSON text. Otherwise the Gateway Wallet signs
// a link to a separate message instead of the field's contents.
export function flatMessage(message) {
  return Object.fromEntries(
    Object.entries(message).map(([key, value]) => {
      if (isMessageLink(value)) throw new Error('A field cannot contain only an AO link.');
      return [key, value !== null && typeof value === 'object' ? JSON.stringify(value) : value];
    })
  );
}

export function bytePayload(blob) {
  const body = new FormData();
  body.append('payload', blob, 'data');
  return body;
}
