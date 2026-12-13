import { Buffer } from 'buffer';
import { committerAddress } from './nativeMessageVerification';

export type WalletChoice = { provider: 'gateway' | 'wander' | 'permaweb' | 'web'; url?: string };
export type BrowserWallet = WalletChoice & { address: string };

type Message = Record<string, any>;
type Item = { data: Uint8Array; tags: Array<{ name: string; value: string }> };
type Provider = {
  getActiveAddress(): Promise<string> | string | undefined;
  signDataItem(item: Item): Promise<ArrayBuffer | Uint8Array>;
};

export type WalletSigner = {
  owner(): Promise<string | null>;
  write(message: Message | Blob, label: string): Promise<string>;
};

const addressPattern = /^[A-Za-z0-9_-]{43}$/;

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Buffer.from(hash).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function post(url: string, body: BodyInit | null, contentType: string, hosted: boolean) {
  return fetch(url, {
    method: 'POST',
    credentials: hosted ? 'include' : 'omit',
    headers: { accept: 'application/json', 'content-type': contentType, ...(hosted && { 'accept-bundle': 'true' }) },
    body,
    redirect: 'error',
  });
}

// A stock cookie hook appends a set-cookie step. Resolve a map so that step
// can succeed. The map keys are lowercased, so recover the ID from the signature.
function gatewaySigner(base: string): WalletSigner {
  return {
    async owner() {
      const response = await post(base + '/~secret@1.0/commit/committers', '{}', 'application/json', true);
      const result = await response.json();
      if (response.status === 400 && result.body === 'No wallets found to sign with.') return null;
      if (response.status === 401 || response.status === 403) return null;
      const owner = committerAddress(result['1'] || '');
      if (!response.ok || !addressPattern.test(owner) || result['2']) {
        throw new Error('Could not determine the Gateway Wallet owner.');
      }
      return owner;
    },
    async write(message, label) {
      const file = message instanceof Blob;
      const response = await post(
        base + '//commitments?%21',
        file ? message : JSON.stringify(message),
        file ? message.type || 'application/octet-stream' : 'application/json',
        true
      );
      if (!response.ok) throw new Error(`Gateway Wallet ${label} failed (${response.status}).`);
      const commitments: Record<string, Message> = await response.json();
      const signed = Object.entries(commitments).filter(([, entry]) => entry?.committer && entry.signature);
      if (signed.length !== 1) throw new Error('Expected one Gateway Wallet signature.');
      const [[key, commitment]] = signed;
      const id = await digest(Buffer.from(commitment.signature, 'base64'));
      if (key.toLowerCase() !== id.toLowerCase()) throw new Error('Gateway Wallet commitment ID mismatch.');
      return id;
    },
  };
}

let webWallet: InstanceType<typeof import('arweave-wallet-connector').ArweaveWebWallet> | undefined;

async function providerFor(choice: WalletChoice, connect: boolean): Promise<Provider> {
  if (choice.provider === 'web') {
    const url = new URL(choice.url || '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Use the HTTPS wallet location without credentials, query or fragment.');
    }
    const { ArweaveWebWallet } = await import('arweave-wallet-connector');
    if (!webWallet) webWallet = new ArweaveWebWallet({ name: 'Odysee' }, { localStorageKey: false });
    const wallet = webWallet;
    wallet.setUrl(url);
    if (!wallet.connected) await wallet.connect();
    return {
      getActiveAddress: () => wallet.address,
      // The connector's declaration narrows data to string. Both its RPC
      // and the web wallet accept byte arrays, including binary media.
      signDataItem: (item) => (wallet as unknown as Provider).signDataItem(item),
    };
  }

  const os = (window as Window & { permawebConnect?: typeof window.arweaveWallet }).permawebConnect;
  const wallet =
    choice.provider === 'permaweb'
      ? os
      : choice.provider === 'wander' && window.arweaveWallet !== os
        ? window.arweaveWallet
        : undefined;
  if (
    !wallet ||
    !('signDataItem' in wallet) ||
    typeof wallet.signDataItem !== 'function' ||
    !wallet.getActiveAddress ||
    !wallet.connect
  ) {
    throw new Error('The selected wallet is unavailable or cannot sign data items.');
  }
  if (connect) await wallet.connect(['ACCESS_ADDRESS', 'SIGN_TRANSACTION'], { name: 'Odysee' });
  return wallet as unknown as Provider;
}

export async function connectWallet(choice: WalletChoice): Promise<BrowserWallet | undefined> {
  if (choice.provider === 'gateway') return undefined;
  const provider = await providerFor(choice, true);
  const address = await provider.getActiveAddress();
  if (!address || !addressPattern.test(address)) throw new Error('The wallet did not return an Arweave address.');
  return { ...choice, address };
}

function uploadTags(message: Message): Message {
  const media = message['media-type'] || '';
  const type = media.startsWith('video/')
    ? 'video'
    : media.startsWith('audio/')
      ? 'music'
      : media.startsWith('image/')
        ? 'image'
        : media.startsWith('text/markdown')
          ? 'blog-post'
          : 'social-post';
  const title = message.title || message.name;
  if (!title || Array.from(title).length > 150) throw new Error('Upload titles must be 1 to 150 characters.');
  return { ...message, type, title };
}

export async function walletItem(message: Message | Blob): Promise<Item> {
  if (message instanceof Blob) {
    return {
      data: new Uint8Array(await message.arrayBuffer()),
      tags: [
        { name: 'Content-Type', value: message.type || 'application/octet-stream' },
        { name: 'ao-data-key', value: 'body' },
      ],
    };
  }
  const fields = message.schema === 'odysee-upload@1.0' && !message['revision-of'] ? uploadTags(message) : message;
  const names: Record<string, string> = { title: 'Title', type: 'Type', 'content-type': 'Content-Type' };
  const tags = Object.entries(fields)
    .filter(([key, value]) => key !== 'body' && value != null)
    .map(([key, value]) => ({
      name: names[key] || key,
      value: typeof value === 'object' ? JSON.stringify(value) : String(value),
    }));
  if (fields.body) tags.push({ name: 'ao-data-key', value: 'body' });
  return { tags, data: new TextEncoder().encode(fields.body || '') };
}

export function walletSigner(base: string, wallet?: BrowserWallet): WalletSigner {
  if (!wallet) return gatewaySigner(base);

  async function activeProvider() {
    const provider = await providerFor(wallet, false);
    if ((await provider.getActiveAddress()) !== wallet.address)
      throw new Error('Wallet changed. Please sign in again.');
    return provider;
  }

  return {
    async owner() {
      await activeProvider();
      return wallet.address;
    },
    async write(message, label) {
      const { DataItem, ArweaveSigner, SignatureConfig } = await import('warp-arbundles');
      const provider = await activeProvider();
      const input = await walletItem(message);
      const signed = await provider.signDataItem(input);
      const raw = Buffer.from(new Uint8Array(signed));
      const item = new DataItem(raw);
      if (
        item.signatureType !== SignatureConfig.ARWEAVE ||
        (await digest(item.rawOwner)) !== wallet.address ||
        item.target ||
        JSON.stringify(item.tags) !== JSON.stringify(input.tags) ||
        !item.rawData.equals(Buffer.from(input.data.buffer, input.data.byteOffset, input.data.byteLength)) ||
        !(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature))
      )
        throw new Error('The wallet returned a different or invalid data item.');
      const id = await item.id;
      await activeProvider();
      const video = message instanceof Blob && message.type.startsWith('video/');
      const path = video ? '//id?committers=all' : '/~bundler@1.0/item';
      const response = await post(base + path, raw, 'application/ans104', false);
      if (!response.ok) throw new Error(`Signed ${label} failed (${response.status}).`);
      const receipt = await response.json();
      if ((video ? receipt.body : receipt.id) !== id) throw new Error('The node returned a different data item ID.');
      return id;
    },
  };
}
