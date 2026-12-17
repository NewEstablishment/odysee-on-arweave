export const STORE_ITEM_PATH = '/~ans104@1.0/deserialize&cache-control=no-cache,store';
export const STORE_VIDEO_PATH = STORE_ITEM_PATH + '/id&committers=all';

export function isMessageLink(value) {
  return typeof value === 'string' && /^ao:[\w-]{43}$/.test(value);
}

// Sign structured fields as JSON text: an item's tags hold text alone, and a
// field that is only an AO link would read back as the message it names.
export function flatMessage(message) {
  return Object.fromEntries(
    Object.entries(message).map(([key, value]) => {
      if (isMessageLink(value)) throw new Error('A field cannot contain only an AO link.');
      return [key, value !== null && typeof value === 'object' ? JSON.stringify(value) : value];
    })
  );
}
