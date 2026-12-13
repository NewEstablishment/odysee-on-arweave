import { Buffer } from 'buffer';
import { HLS_TYPE } from './nativeHls';
import { committerAddress } from './nativeMessageVerification';

export type WalletChoice = { provider: 'gateway' | 'wander' | 'permaweb' | 'web'; url?: string };
export type BrowserWallet = WalletChoice & { address: string };

type Message = Record<string, any>;
type VideoPart = { 'channel-id': string; 'hls-key': string };
type Item = { data: Uint8Array; tags: Array<{ name: string; value: string }> };
type Provider = {
  getActiveAddress(): Promise<string> | string | undefined;
  signDataItem(item: Item): Promise<ArrayBuffer | Uint8Array>;
};

export type WalletSigner = {
  owner(): Promise<string | null>;
  write(message: Message | Blob, label: string, part?: VideoPart): Promise<string>;
};

const addressPattern = /^[A-Za-z0-9_-]{43}$/;

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Buffer.from(hash).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function post(url: string, body: BodyInit, contentType: string, hosted: boolean, part?: VideoPart) {
  return fetch(url, {
    method: 'POST',
    credentials: hosted ? 'include' : 'omit',
    headers: {
      ...part,
      accept: 'application/json',
      'content-type': contentType,
      ...(hosted && { 'accept-bundle': 'true' }),
    },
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
    async write(message, label, part) {
      const file = message instanceof Blob;
      const response = await post(
        base + '//commitments?%21',
        file ? message : JSON.stringify(message),
        file ? message.type || 'application/octet-stream' : 'application/json',
        true,
        part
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
let webConnection: Promise<string> | undefined;

async function providerFor(choice: WalletChoice, connect: boolean): Promise<Provider> {
  if (choice.provider === 'web') {
    const url = new URL(choice.url || '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Use the HTTPS wallet location without credentials, query or fragment.');
    }
    const { ArweaveWebWallet } = await import('arweave-wallet-connector');
    if (!webWallet) webWallet = new ArweaveWebWallet({ name: 'Odysee' }, { localStorageKey: false });
    const wallet = webWallet;
    if (webConnection && wallet.url !== url.origin) throw new Error('Another wallet connection is pending.');
    wallet.setUrl(url);
    if (!wallet.connected) {
      // Session recovery and the initial account read can overlap.
      webConnection ??= wallet.connect().finally(() => {
        webConnection = undefined;
      });
      await webConnection;
    }
    return {
      getActiveAddress: () => wallet.address,
      // arweave.app runs the 1.0.2 verifier, which only accepts strings.
      signDataItem: async ({ data, tags }) =>
        new Uint8Array(
          await wallet.signDataItem({
            data: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data),
            tags,
          })
        ),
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

async function walletItem(message: Message | Blob, part?: VideoPart): Promise<Item> {
  if (message instanceof Blob) {
    return {
      data: new Uint8Array(await message.arrayBuffer()),
      tags: [
        { name: 'Content-Type', value: message.type || 'application/octet-stream' },
        ...Object.entries(part || {}).map(([name, value]) => ({ name, value })),
      ],
    };
  }
  const fields = message.schema === 'odysee-upload@1.0' && !message['revision-of'] ? uploadTags(message) : message;
  const names: Record<string, string> = {
    title: 'Title',
    type: 'Type',
    'content-type': 'Content-Type',
    description: 'Description',
  };
  // Long descriptions and profile bios can exceed the ANS-104 tag budget.
  const dataKey = !fields.body && fields.description?.length > 300 ? 'description' : 'body';
  const tags = Object.entries(fields)
    .filter(([key, value]) => key !== dataKey && value != null)
    .map(([key, value]) => ({
      name: names[key] || key,
      value: typeof value === 'object' ? JSON.stringify(value) : String(value),
    }));
  const data = new TextEncoder().encode(fields[dataKey] || '');
  // Use the raw data field for profile bios and M3U8 text. Stock verification
  // re-encodes a renamed data field above 3072 bytes as a bundle.
  const rawBody =
    fields.schema === 'odysee-profile-revision@1.0' || (dataKey === 'body' && fields['content-type'] === HLS_TYPE);
  if (data.length && !rawBody) {
    if (data.length > 3072) throw new Error(`Wallet-signed ${dataKey} exceeds 3072 UTF-8 bytes.`);
    tags.push({ name: 'ao-data-key', value: dataKey });
  }
  return { tags, data };
}

// Keep a nonextractable key only for this upload. The user's signed
// playlist or single-file descriptor commits to the exact media IDs.
async function localVideoSigner() {
  const { createData, SignatureConfig } = await import('warp-arbundles');
  const keys = await crypto.subtle.generateKey(
    { name: 'RSA-PSS', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  const { n } = await crypto.subtle.exportKey('jwk', keys.publicKey);
  if (!n) throw new Error('Could not prepare local video signature.');
  const publicKey = Buffer.from(n, 'base64');
  const signer = {
    publicKey,
    signatureType: SignatureConfig.ARWEAVE,
    signatureLength: publicKey.length,
    ownerLength: publicKey.length,
    async sign(bytes: Uint8Array) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, keys.privateKey, new Uint8Array(bytes))
      );
    },
  };
  return async function localVideoItem({ data, tags }: Item) {
    const item = createData(data, signer, { tags });
    await item.sign(signer);
    return item;
  };
}

export function walletSigner(base: string, wallet?: BrowserWallet): WalletSigner {
  if (!wallet) return gatewaySigner(base);

  let localVideo: ReturnType<typeof localVideoSigner> | undefined;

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
    async write(message, label, part) {
      const { DataItem, ArweaveSigner, SignatureConfig } = await import('warp-arbundles');
      const provider = await activeProvider();
      const disposable =
        message instanceof Blob && (Boolean(part) || (wallet.provider === 'web' && message.type.startsWith('video/')));
      if (wallet.provider === 'web' && message instanceof Blob && !disposable)
        throw new Error('This web wallet cannot sign binary attachments.');
      const input = await walletItem(message, part);
      const expectedTags = JSON.stringify(input.tags);
      const expectedData = Buffer.from(input.data);
      const signPiece = disposable ? await (localVideo ??= localVideoSigner()) : null;
      const item = signPiece
        ? await signPiece(input)
        : new DataItem(Buffer.from(new Uint8Array(await provider.signDataItem(input))));
      if (
        item.signatureType !== SignatureConfig.ARWEAVE ||
        (!disposable && (await digest(item.rawOwner)) !== wallet.address) ||
        item.target ||
        JSON.stringify(item.tags) !== expectedTags ||
        !item.rawData.equals(expectedData) ||
        !(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature))
      )
        throw new Error('The wallet returned a different or invalid data item.');
      const id = await item.id;
      await activeProvider();
      const raw = item.getRaw();
      if (!(raw.buffer instanceof ArrayBuffer)) throw new Error('Expected an unshared data item.');
      const response = await post(
        base + '/~bundler@1.0/item',
        new Uint8Array(raw.buffer, raw.byteOffset, raw.length),
        'application/ans104',
        false
      );
      if (!response.ok) throw new Error(`Signed ${label} failed (${response.status}).`);
      const receipt = await response.json();
      if (receipt.id !== id) throw new Error('The node returned a different data item ID.');
      return id;
    },
  };
}
