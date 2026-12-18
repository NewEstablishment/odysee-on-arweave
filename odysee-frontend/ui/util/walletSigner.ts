// The user's wallet signs every write: an extension (`window.permawebConnect`,
// Wander as `window.arweaveWallet`), else the embedded PermawebOS web wallet.
// The page checks each signed item, stores it on the node with one POST so it
// shows at once, then hands the wallet one ANS-104 bundle of the action's
// items to `dispatch` to its own bundler. Video pieces stay on the node.
import { Buffer } from 'buffer';
import { HLS_TYPE } from './nativeHls.ts';
import { NATIVE_UPLOAD_DESCRIPTION_TYPE } from './nativeUploads.ts';
import { NATIVE_CHANNEL_TYPE } from './nativeChannels.ts';
import { STORE_ITEM_PATH, STORE_VIDEO_PATH, flatMessage } from './nativeWrite.mjs';
import { ownerAddress, verifyNativeMessage } from './nativeMessageVerification.ts';
import { ENVELOPE_LABEL, type EnvelopeRecipient, type KeyWrap } from './weavemail.ts';

export type WalletChoice = { provider: 'permaweb' | 'wander' | 'web'; url?: string };
export type BrowserWallet = WalletChoice & { address: string };

type Message = Record<string, any>;
type Item = { data: Uint8Array; tags: Array<{ name: string; value: string }> };
type Signed = { id: string; rawId: Uint8Array; bytes: Uint8Array };

// The Arweave browser wallet API, as the page uses it.
export type WalletProvider = {
  connect(permissions: Array<string>, appInfo?: { name?: string }): Promise<void>;
  getActiveAddress(): Promise<string>;
  getActivePublicKey(): Promise<string>;
  signDataItem(item: Item): Promise<ArrayBuffer | Uint8Array>;
  batchSignDataItem?(items: Array<Item>): Promise<Array<ArrayBuffer | Uint8Array>>;
  dispatch(transaction: object): Promise<{ id: string; type?: string }>;
  decrypt(data: Uint8Array, options: Record<string, unknown>): Promise<ArrayBuffer | Uint8Array>;
  events?: { on(name: string, handler: (value: unknown) => void): void };
};

// Writes one item of an action and returns its ID.
export type Write = (message: Message | Blob, label: string) => Promise<string>;

export type WalletSigner = {
  owner(): Promise<string>;
  // One user action: its items are dispatched together once it succeeds.
  write<T>(action: (write: Write) => Promise<T>): Promise<T>;
  // Video pieces, signed together and kept on the node alone.
  store(pieces: Array<{ body: Blob; fields: Record<string, string> }>, label: string): Promise<Array<string>>;
  // Private data is sealed to the account's key and opened by its wallet.
  recipient(): Promise<EnvelopeRecipient>;
  unwrap(wrapped: Uint8Array, wrap: KeyWrap): Promise<Uint8Array>;
};

const PERMISSIONS = ['ACCESS_ADDRESS', 'ACCESS_PUBLIC_KEY', 'SIGN_TRANSACTION', 'DISPATCH', 'DECRYPT'];
const addressPattern = /^[A-Za-z0-9_-]{43}$/;
// Transient answers, worth the same request again.
const RETRY_STATUSES = [408, 425, 429];
const RETRY_DELAYS = [0, 1000, 3000];

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function nodeUnavailable(): never {
  throw new Error('Could not reach the node. Check your connection and try again.');
}

// Video bytes stay on the node: they are stored and never dispatched. A
// playlist is a signed text message, even with Type=video.
function staysOnNode(message: Message | Blob) {
  return (
    message instanceof Blob &&
    (!message.type || message.type === 'application/octet-stream' || message.type.startsWith('video/'))
  );
}

// One POST stores the item. Large items answer with their ID alone.
async function storeItem(base: string, item: Signed, label: string, path: string) {
  let response: Response | undefined;
  for (const delay of RETRY_DELAYS) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    response = await fetch(base + path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/octet-stream' },
      body: new Uint8Array(item.bytes),
      redirect: 'error',
    }).catch(nodeUnavailable);
    if (!RETRY_STATUSES.includes(response.status) && response.status < 500) break;
  }
  if (response.status === 402) throw new Error('The free upload allowance is used up.');
  if (!response.ok) throw new Error(`Could not save the ${label} (${response.status}). Try again.`);
  const stored = await response.json();
  const confirmed =
    path === STORE_VIDEO_PATH
      ? stored.body === item.id
      : stored.commitments?.[item.id]?.['commitment-device'] === 'ans104@1.0';
  if (!confirmed) throw new Error(`The node did not confirm storing the ${label}.`);
}

// A bundle's integers are 32-byte little-endian.
function bundleInteger(value: number): Uint8Array {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  return bytes;
}

// ANS-104 binary bundle: the item count, a size and an ID for each item, then
// the items.
export function ans104Bundle(items: Array<Signed>): Uint8Array {
  const parts = [
    bundleInteger(items.length),
    ...items.flatMap(({ rawId, bytes }) => [bundleInteger(bytes.length), rawId]),
    ...items.map(({ bytes }) => bytes),
  ];
  const bundle = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((offset, part) => (bundle.set(part, offset), offset + part.length), 0);
  return bundle;
}

// A data-only transaction whose data is the bundle. The wallet signs it as
// an item and sends it to its bundler, which unpacks the items by their IDs.
export async function bundleTransaction(items: Array<Signed>) {
  // As `util/arweave` reads it: the browser build's default export.
  const { default: module }: any = await import('arweave');
  const Arweave = module.default || module;
  // The anchor and reward are the wallet's to set: the page reads no gateway.
  const transaction = await Arweave.init({}).createTransaction({ data: ans104Bundle(items), last_tx: '', reward: '0' });
  transaction.addTag('Bundle-Format', 'binary');
  transaction.addTag('Bundle-Version', '2.0.0');
  return transaction;
}

async function providerFor(choice: WalletChoice, connect: boolean): Promise<WalletProvider> {
  const browser = window as unknown as { permawebConnect?: WalletProvider; arweaveWallet?: unknown };
  let wallet: WalletProvider | undefined;
  if (choice.provider === 'web') {
    const { webWalletProvider } = await import('./webWallet.ts');
    wallet = (await webWalletProvider(choice.url || '')) as unknown as WalletProvider;
  } else if (choice.provider === 'permaweb') {
    wallet = browser.permawebConnect;
  } else if (browser.arweaveWallet !== browser.permawebConnect) {
    wallet = browser.arweaveWallet as WalletProvider;
  }
  if (
    !wallet ||
    ['connect', 'getActiveAddress', 'getActivePublicKey', 'signDataItem', 'dispatch', 'decrypt'].some(
      (method) => typeof (wallet as Record<string, unknown>)[method] !== 'function'
    )
  ) {
    throw new Error('The selected wallet is unavailable or cannot sign data items.');
  }
  if (connect) await wallet.connect(PERMISSIONS, { name: 'Odysee' });
  return wallet;
}

// The wallet's active account. `connect` asks for the page's permissions.
export async function connectWallet(choice: WalletChoice, connect = true): Promise<BrowserWallet> {
  const provider = await providerFor(choice, connect);
  const address = await provider.getActiveAddress();
  if (!address || !addressPattern.test(address)) throw new Error('The wallet did not return an account address.');
  return { provider: choice.provider, ...(choice.url && { url: choice.url }), address };
}

// Call `switched` with the wallet's new active address when the user picks
// another account in it.
export async function followWalletAccount(wallet: BrowserWallet, switched: (address: string) => void) {
  const changed = (address: unknown) => {
    if (typeof address === 'string' && address !== wallet.address) switched(address);
  };
  if (wallet.provider === 'web') {
    (await providerFor(wallet, false)).events?.on('activeAddress', changed);
  } else {
    window.addEventListener('walletSwitch', (event) => changed((event as CustomEvent).detail?.address));
  }
}

async function walletItem(message: Message | Blob, fields?: Record<string, string>): Promise<Item> {
  if (message instanceof Blob) {
    return {
      data: new Uint8Array(await message.arrayBuffer()),
      tags: [
        { name: 'Content-Type', value: message.type || 'application/octet-stream' },
        ...Object.entries(fields || {}).map(([name, value]) => ({ name, value })),
      ],
    };
  }
  const names: Record<string, string> = {
    title: 'Title',
    type: 'Type',
    'content-type': 'Content-Type',
    description: 'Description',
  };
  // Long descriptions and profile bios can exceed the ANS-104 tag budget.
  const dataKey = !message.body && message.description?.length > 300 ? 'description' : 'body';
  const tags = Object.entries(message)
    .filter(([key, value]) => key !== dataKey && value != null)
    .map(([key, value]) => ({
      name: names[key] || key,
      value: String(value),
    }));
  const data = new TextEncoder().encode(message[dataKey] || '');
  // Use the raw data field for profile bios, M3U8 and description text. Stock
  // verification re-encodes a renamed data field above 3072 bytes as a bundle.
  const rawBody =
    message.type === NATIVE_CHANNEL_TYPE ||
    (dataKey === 'body' && [HLS_TYPE, NATIVE_UPLOAD_DESCRIPTION_TYPE].includes(message['content-type']));
  if (data.length && !rawBody) {
    if (data.length > 3072) throw new Error(`Wallet-signed ${dataKey} exceeds 3072 UTF-8 bytes.`);
    tags.push({ name: 'ao-data-key', value: dataKey });
  }
  return { tags, data };
}

// The item the wallet signed must be the one asked for, signed by the
// account, and verify as readers verify it.
async function checkedItem(signed: ArrayBuffer | Uint8Array, input: Item, address: string): Promise<Signed> {
  const { DataItem } = await import('warp-arbundles');
  const bytes = new Uint8Array(signed);
  const item = new DataItem(Buffer.from(bytes));
  const id = await Promise.resolve(item.id).catch(() => '');
  const verified = id && (await verifyNativeMessage(id, { loadItem: async () => bytes.buffer }));
  if (
    !verified ||
    verified.owner !== address ||
    item.target ||
    JSON.stringify(item.tags) !== JSON.stringify(input.tags) ||
    !item.rawData.equals(Buffer.from(input.data))
  )
    throw new Error('The wallet returned a different or invalid data item.');
  return { id, rawId: new Uint8Array(await item.rawId), bytes };
}

export function walletSigner(
  base: string,
  wallet: BrowserWallet,
  dispatchFailed: (ids: Array<string>, error: unknown) => void
): WalletSigner {
  // The wallet is not asked for its address on every call: each item it
  // signs must be the account's (`checkedItem`), and `followWalletAccount`
  // handles a switch.
  const activeProvider = () => providerFor(wallet, false);

  async function sign(inputs: Array<Item>): Promise<Array<Signed>> {
    const provider = await activeProvider();
    // The wallet gets copies: each item must be the one the page asked for.
    const asked = inputs.map(({ data, tags }) => ({ data: data.slice(), tags: tags.map((tag) => ({ ...tag })) }));
    const signed =
      asked.length > 1 && provider.batchSignDataItem
        ? await provider.batchSignDataItem(asked)
        : await Promise.all(asked.map((input) => provider.signDataItem(input)));
    if (signed?.length !== inputs.length) throw new Error('The wallet did not sign every item.');
    return Promise.all(signed.map((bytes, index) => checkedItem(bytes, inputs[index], wallet.address)));
  }

  return {
    async owner() {
      await activeProvider();
      return wallet.address;
    },
    async write(action) {
      const items: Array<Signed> = [];
      const result = await action(async (message, label) => {
        if (!(message instanceof Blob)) message = flatMessage(message);
        const [item] = await sign([await walletItem(message)]);
        await storeItem(base, item, label, message instanceof Blob ? STORE_VIDEO_PATH : STORE_ITEM_PATH);
        if (!staysOnNode(message)) items.push(item);
        return item.id;
      });
      if (items.length) {
        // The node already serves the items: a failed dispatch delays only
        // their copy on Arweave.
        await bundleTransaction(items)
          .then(async (transaction) => (await activeProvider()).dispatch(transaction))
          .catch((error) =>
            dispatchFailed(
              items.map(({ id }) => id),
              error
            )
          );
      }
      return result;
    },
    async store(pieces, label) {
      const inputs = await Promise.all(pieces.map(({ body, fields }) => walletItem(body, fields)));
      const items = await sign(inputs);
      for (const item of items) await storeItem(base, item, label, STORE_VIDEO_PATH);
      return items.map(({ id }) => id);
    },
    // An RSA modulus, or a secp256k1 key in either form.
    async recipient() {
      let key = new Uint8Array(Buffer.from((await (await activeProvider()).getActivePublicKey()) || '', 'base64'));
      let owner = key;
      const secp256k1 = key.length === 33 || key.length === 65;
      if (secp256k1) {
        const { secp256k1: curve } = await import('@noble/curves/secp256k1.js');
        const point = curve.Point.fromBytes(key);
        [key, owner] = [point.toBytes(true), point.toBytes(false)];
      }
      if ((await ownerAddress(owner, secp256k1 ? 3 : 1).catch(() => '')) !== wallet.address)
        throw new Error('The wallet returned another account’s public key.');
      if (wallet.provider !== 'wander')
        return { publicKey: key, wrap: secp256k1 ? 'ecies-secp256k1' : 'rsa-oaep-permawebos' };
      if (secp256k1) throw new Error('Wander cannot decrypt for this account.');
      return { publicKey: key, wrap: 'rsa-oaep' };
    },
    async unwrap(wrapped, wrap) {
      const options = {
        'rsa-oaep': { name: 'RSA-OAEP' },
        'rsa-oaep-permawebos': { name: 'RSA-OAEP', label: ENVELOPE_LABEL },
        // PermawebOS takes an RSA-OAEP label as bytes and an ECIES label as text.
        'ecies-secp256k1': { name: 'ECIES-secp256k1', label: new TextDecoder().decode(ENVELOPE_LABEL) },
      }[wrap];
      return new Uint8Array(await (await activeProvider()).decrypt(wrapped, options));
    },
  };
}
