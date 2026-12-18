// A wallet extension for browser tests: `window.permawebConnect` (the
// PermawebOS extension, which also answers as `window.arweaveWallet`) or
// Wander's `window.arweaveWallet`, in every page of a context. A test wallet
// in this process answers each call, as an extension's own process does:
// real keys, real signatures, and a dispatch that stays in this process.
import { deserializeFromMessage, serializeForMessage } from '@permawebos/web-wallet';

// Bytes cross the page boundary as base64.
function encode(value) {
  if (value instanceof ArrayBuffer) value = new Uint8Array(value);
  if (ArrayBuffer.isView(value))
    return { bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encode(entry)]));
  return value;
}

function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    if (typeof value.bytes === 'string' && Object.keys(value).length === 1)
      return new Uint8Array(Buffer.from(value.bytes, 'base64'));
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decode(entry)]));
  }
  return value;
}

export async function injectWallet(context, wallet) {
  await context.exposeFunction('odyseeTestWallet', async (method, args) =>
    encode(await wallet.provider[method](...decode(args)))
  );
  await context.addInitScript(
    ({ flavor }) => {
      const encode = (value) => {
        if (value instanceof ArrayBuffer) value = new Uint8Array(value);
        if (ArrayBuffer.isView(value)) {
          const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
          return { bytes: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')) };
        }
        if (Array.isArray(value)) return value.map(encode);
        if (value && typeof value === 'object')
          return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encode(entry)]));
        return value;
      };
      const decode = (value) => {
        if (Array.isArray(value)) return value.map(decode);
        if (value && typeof value === 'object') {
          if (typeof value.bytes === 'string' && Object.keys(value).length === 1)
            return Uint8Array.from(atob(value.bytes), (char) => char.charCodeAt(0));
          return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decode(entry)]));
        }
        return value;
      };
      const call = async (method, ...args) => decode(await window.odyseeTestWallet(method, encode(args)));
      const api = {
        walletName: flavor === 'wander' ? 'ArConnect' : 'PermawebOS',
        connect: (permissions) => call('connect', permissions),
        getActiveAddress: () => call('getActiveAddress'),
        getActivePublicKey: () => call('getActivePublicKey'),
        signDataItem: (item) => call('signDataItem', item),
        batchSignDataItem: (items) => call('batchSignDataItem', items),
        // The page hands over an arweave-js transaction.
        dispatch: (transaction) => call('dispatch', transaction.toJSON()),
        decrypt: (data, options) => call('decrypt', data, options),
      };
      window.arweaveWallet = api;
      if (flavor !== 'wander') window.permawebConnect = api;
    },
    { flavor: wallet.flavor }
  );
  return wallet;
}

// The PermawebOS web wallet for browser tests, hosted at `url`, a local origin
// other than the page's. Its frame speaks the SDK's protocol and the test
// wallet answers each request, as a wallet that signs without asking does.
// Each approval window the SDK opens stays blank until the page closes it.
export async function injectWebWallet(context, wallet, url) {
  await context.exposeBinding('odyseeWebWallet', async ({ frame }, method, args) => {
    if (!frame.url().startsWith(url)) throw new Error('Not the wallet frame');
    return serializeForMessage(await wallet.provider[method](...deserializeFromMessage(args)));
  });
  await context.route(url + '**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: new URL(route.request().url()).pathname.endsWith('/approval.html') ? '<title>Approve</title>' : frame,
    })
  );
  return wallet;
}

const frame = `<script>
const client = new URLSearchParams(location.search).get('client-origin');
const send = (message) => parent.postMessage({ protocolVersion: 2, ...message }, client);
let sessionId;
addEventListener('message', async ({ data, origin, source }) => {
  if (origin !== client || source !== parent) return;
  if (data.type === 'PERMAWEBOS_WEB_WALLET_INIT') {
    sessionId = data.sessionId;
    send({ type: 'PERMAWEBOS_WEB_WALLET_READY', sessionId, walletVersion: 'test' });
  }
  if (data.type !== 'PERMAWEBOS_WEB_WALLET_REQUEST' || data.sessionId !== sessionId) return;
  try {
    const result = await window.odyseeWebWallet(data.method, data.args);
    send({ type: 'PERMAWEBOS_WEB_WALLET_RESPONSE', sessionId, id: data.id, result });
  } catch (error) {
    send({ type: 'PERMAWEBOS_WEB_WALLET_RESPONSE', sessionId, id: data.id, error: { message: String(error.message) } });
  }
});
send({ type: 'PERMAWEBOS_WEB_WALLET_HELLO' });
</script>`;
