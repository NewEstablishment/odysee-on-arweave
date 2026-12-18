// The app under test: a plain page that uses the PermawebOS wallet the way
// a client does. `?wallet=extension` uses the injected `window.permawebConnect`.
// `?wallet=web&wallet-url=<origin>` embeds the hosted wallet with the
// `@permawebos/web-wallet` SDK. The harness queues a call, then clicks
// "Run the next wallet call", so each call starts in a real user gesture.
const params = new URLSearchParams(location.search);
const mode = params.get('wallet');
const log = document.getElementById('log');
const results = [];
let next = null;

const toBytes = (b64url) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function toB64url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// `{ $bytes }` stands for binary on the way in and out.
function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    if (typeof value.$bytes === 'string') return toBytes(value.$bytes);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]));
  }
  return value;
}

function encode(value) {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return { $bytes: toB64url(value) };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  }
  return value;
}

async function connectExtension() {
  if (window.permawebConnect) return window.permawebConnect;
  await new Promise((resolve) => window.addEventListener('permawebConnectLoaded', resolve, { once: true }));
  return window.permawebConnect;
}

async function embedWebWallet() {
  const sdk = await import('/sdk/index.js');
  const walletUrl = params.get('wallet-url');
  const provider = sdk.createWebWalletClientProvider({ walletUrl });
  const holder = document.createElement('div');
  holder.setAttribute('data-web-wallet-window', '');
  const frame = document.createElement('iframe');
  frame.title = 'PermawebOS wallet';
  // The values `WebWalletFrame` sets.
  frame.setAttribute('allow', 'clipboard-write; storage-access');
  frame.setAttribute(
    'sandbox',
    'allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-storage-access-by-user-activation'
  );
  frame.referrerPolicy = 'no-referrer';
  frame.src = sdk.resolveWebWalletConnectionUrl(location, walletUrl).href;
  holder.append(frame);
  document.body.append(holder);
  provider.attachFrame(frame);
  return provider;
}

// An arweave-js transaction, made the way an app makes one. Its gateway is
// the harness's local sink.
async function transaction({ data, tags = [], target, quantity, gateway }) {
  const arweave = window.Arweave.init(gateway);
  const attributes = { data: data ? toBytes(data) : undefined };
  if (target) Object.assign(attributes, { target, quantity });
  const tx = await arweave.createTransaction(attributes);
  for (const { name, value } of tags) tx.addTag(name, value);
  return tx;
}

async function run({ method, args = [], tx }) {
  const provider = await window.harness.provider;
  const input = decode(args);
  if (tx) input.unshift(await transaction(tx));
  return provider[method](...input);
}

function record(index, outcome) {
  results[index] = outcome;
  log.textContent += `#${index} ${outcome.ok ? 'ok' : 'error ' + (outcome.error.code || outcome.error.message)}\n`;
}

window.harness = {
  mode,
  results,
  provider: mode === 'web' ? embedWebWallet() : connectExtension(),
  // The next call that "Run the next wallet call" makes. Returns its index.
  queue(call) {
    next = { ...call, index: results.length };
    results.push(undefined);
    return next.index;
  },
  // A call that starts `ms` after this, from a timer: a page doing it on its
  // own, with no user gesture behind it once the last one has expired.
  later(call, ms) {
    const index = results.length;
    results.push(undefined);
    setTimeout(() => {
      log.textContent += `#${index} ${call.method} from a timer\n`;
      run(call).then(
        (value) => record(index, { ok: true, value: encode(value) }),
        (error) =>
          record(index, {
            ok: false,
            error: { name: error?.name, code: error?.code, message: String(error?.message || error) },
          })
      );
    }, ms);
    return index;
  },
  // A call without a gesture, for reads.
  async call(method, ...args) {
    const provider = await this.provider;
    return encode(await provider[method](...decode(args)));
  },
  encode,
  decode,
};

document.getElementById('run').addEventListener('click', () => {
  const call = next;
  next = null;
  if (!call) return;
  log.textContent += `#${call.index} ${call.tx ? 'transaction ' : ''}${call.method}\n`;
  run(call).then(
    (value) => record(call.index, { ok: true, value: encode(value) }),
    (error) =>
      record(call.index, {
        ok: false,
        error: { name: error?.name, code: error?.code, message: String(error?.message || error) },
      })
  );
});

window.harness.provider.then(
  () => (document.getElementById('mode').textContent = `Wallet: ${mode}`),
  (error) => (document.getElementById('mode').textContent = `Wallet unavailable: ${error.message}`)
);
