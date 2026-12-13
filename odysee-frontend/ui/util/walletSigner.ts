import { Buffer } from 'buffer';
import { HLS_TYPE } from './nativeHls.ts';
import type { DataItem } from 'warp-arbundles';
import {
  GATEWAY_WALLET_PATH,
  SIGN_ITEM_PATH,
  BYTE_WRITE_PATH,
  STORE_ITEM_PATH,
  STORE_VIDEO_PATH,
  bundleItemPath,
  bytePayload,
  flatMessage,
} from './nativeWrite.mjs';
import { committerAddress } from './nativeMessageVerification.ts';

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

async function post(
  url: string,
  body: BodyInit,
  contentType: string | undefined,
  hosted: boolean,
  accept = 'application/json'
) {
  return fetch(url, {
    method: 'POST',
    credentials: hosted ? 'include' : 'omit',
    headers: {
      accept,
      ...(contentType && { 'content-type': contentType }),
      ...(hosted && { 'accept-bundle': 'true' }),
    },
    body,
    redirect: 'error',
  });
}

export async function createGatewayWallet(base: string) {
  const response = await fetch(base + GATEWAY_WALLET_PATH, {
    credentials: 'include',
    headers: { accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Sign up failed (${response.status}).`);
}

// The picker supplies retry fields only for init, segments and generated
// thumbnails. A playlist is a signed text message, even with Type=video.
function localOnly(message: Message | Blob, part?: VideoPart) {
  return (
    Boolean(part) ||
    (message instanceof Blob &&
      (!message.type || message.type === 'application/octet-stream' || message.type.startsWith('video/')))
  );
}

const bundlers = new Map<string, Promise<string>>();

async function readBundler(base: string) {
  const value = await fetch(base + '/~meta@1.0/info/bundler-ans104', {
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  })
    .then(async (response) => (response.ok ? (await response.text()).trim() : ''))
    .catch(() => '');
  // Check the literal authority before URL normalizes paths like /.. away.
  if (!/^https?:\/\/[^\\/?#@\s]+$/i.test(value) || value.endsWith(':') || !URL.canParse(value)) {
    bundlers.delete(base);
    throw new Error('This node did not provide a valid bundler address. Contact the node operator.');
  }
  return new URL(value).origin;
}

function bundlerFor(base: string) {
  if (!bundlers.has(base)) bundlers.set(base, readBundler(base));
  return bundlers.get(base);
}

function nodeUnavailable(): never {
  throw new Error('Could not reach the node. Check your connection and try again.');
}

async function postItem(base: string, item: DataItem, label: string, bundler: string | undefined) {
  const id = await item.id;
  const raw = item.getRaw();
  if (!(raw.buffer instanceof ArrayBuffer)) throw new Error('Expected an unshared data item.');
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.length);
  const response = bundler
    ? await post(base + bundleItemPath(bundler), bytes, 'application/octet-stream', false, '*/*').catch(nodeUnavailable)
    : await post(base + STORE_VIDEO_PATH, bytes, 'application/octet-stream', false);
  // Payment can fail after acceptance. Never repeat the bundler request.
  if (response.status === 402) throw new Error('The free upload allowance is used up.');
  if (bundler && response.status === 400 && response.headers.get('ao-result') === 'body') {
    const reason = await response.text();
    if (reason === 'blocked_host')
      throw new Error('This node blocks its configured bundler. Contact the node operator.');
    // Stock relay returns an empty body on connection failure.
    if (!reason) throw new Error('The node could not confirm delivery to the bundler. Try again later.');
  }
  if (!response.ok) throw new Error(`Could not save the ${label} (${response.status}). Try again.`);
  if (!bundler) {
    if ((await response.json()).body !== id) throw new Error('The node returned a different data item ID.');
    return id;
  }
  // The relay keeps the bundler's id in the HTTP headers. Its JSON reply only commits to the hashpath.
  if (response.headers.get('id') !== id) throw new Error('The bundler returned a different data item ID.');

  // Resolving /id on a reference would return the ID of its current value.
  for (const delay of [0, 250, 750]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const stored = await post(base + STORE_ITEM_PATH, bytes, 'application/octet-stream', false)
      .then((result) => (result.ok ? result.json() : null))
      .catch(() => null);
    if (stored?.commitments?.[id]?.['commitment-device'] === 'ans104@1.0') return id;
  }
  throw new Error(
    `The bundler accepted the ${label}, but this node could not confirm storage. Do not submit it again. Contact the node operator with ID ${id}.`
  );
}

function gatewaySigner(base: string) {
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
    async write(message: Message | Blob, label: string, bundler: string | undefined) {
      const file = message instanceof Blob;
      const video = !bundler;
      const response = await post(
        base + (video ? BYTE_WRITE_PATH : SIGN_ITEM_PATH),
        file ? bytePayload(message) : JSON.stringify({ payload: message }),
        file ? undefined : 'application/json',
        true,
        video ? 'application/json' : 'application/ans104'
      ).catch(nodeUnavailable);
      if (!response.ok) throw new Error(`Gateway Wallet ${label} failed (${response.status}).`);
      if (!video) {
        const { DataItem } = await import('warp-arbundles');
        return postItem(base, new DataItem(Buffer.from(await response.arrayBuffer())), label, bundler);
      }
      const signed = await response.json();
      if (!addressPattern.test(signed.body)) throw new Error('Gateway Wallet did not return a file ID.');
      return signed.body;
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
      value: String(value),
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
  const gateway = gatewaySigner(base);

  let localVideo: ReturnType<typeof localVideoSigner> | undefined;

  async function activeProvider() {
    if (!wallet) return;
    const provider = await providerFor(wallet, false);
    if ((await provider.getActiveAddress()) !== wallet.address)
      throw new Error('Wallet changed. Please sign in again.');
    return provider;
  }

  return {
    async owner() {
      if (!wallet) return gateway.owner();
      await activeProvider();
      return wallet.address;
    },
    async write(message, label, part) {
      if (!(message instanceof Blob)) message = flatMessage(message);
      const local = localOnly(message, part);
      const bundler = local ? undefined : await bundlerFor(base);
      if (!wallet && !part) return gateway.write(message, label, bundler);
      const { DataItem, ArweaveSigner, SignatureConfig } = await import('warp-arbundles');
      const provider = await activeProvider();
      const disposable = Boolean(part) || (wallet?.provider === 'web' && local);
      if (wallet?.provider === 'web' && message instanceof Blob && !disposable)
        throw new Error('This web wallet cannot sign binary attachments.');
      const input = await walletItem(message, part);
      const expectedTags = JSON.stringify(input.tags);
      const expectedData = Buffer.from(input.data);
      let item: DataItem;
      if (disposable) {
        const signPiece = await (localVideo ??= localVideoSigner());
        item = await signPiece(input);
      } else {
        if (!provider) throw new Error('Missing wallet for signed item.');
        item = new DataItem(Buffer.from(new Uint8Array(await provider.signDataItem(input))));
      }
      if (
        item.signatureType !== SignatureConfig.ARWEAVE ||
        (!disposable && (await digest(item.rawOwner)) !== wallet?.address) ||
        item.target ||
        JSON.stringify(item.tags) !== expectedTags ||
        !item.rawData.equals(expectedData) ||
        !(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature))
      )
        throw new Error('The wallet returned a different or invalid data item.');
      await activeProvider();
      return postItem(base, item, label, bundler);
    },
  };
}
