// The legacy hosted wallet, moved into a wallet the user holds
// (`decisions/self-custody.md`, decision 5, and `decisions/legacy-migration.md`).
//
// With the session's `auth_token`, the hosted wallet service gives a user the
// whole wallet, encrypted with their sync password (`sync/get`), and the SDK
// lists the account's channels (`channel_list`). The page opens the wallet
// here and keeps each channel key whose public key is the one in that
// channel's claim on the node. The keys go only to the user's wallet
// (`importKey`) and to the recovery kit; nothing here sends one anywhere.
//
// A wallet holds a channel key in one of two ways. A key imported into the
// SDK, or made by one older than deterministic channel keys, is a PEM in
// `accounts[].certificates`, keyed by the key's LBRY address (by claim ID in
// the oldest wallets). A newer SDK derives each channel key from the account
// key, at `m/2/<n>`, and stores nothing. So the claims come from
// `channel_list`, and the keys from both places.
//
// This is the only module that calls the legacy API, and the only one that
// exports the beta's Gateway Wallet (`~secret@1.0/export`).
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { legacyMigrationUrls } from './hyperbeamLegacyBoundary.ts';
import { bytesToBase64Url, bytesToHex, base64UrlToBytes } from './lbryClaim.ts';
import { isLegacyChannelId, type LegacyChannel } from './legacyChannels.ts';
import { withRsaPrimes } from './rsaJwk.ts';

// `blob`: not a wallet-sync payload; `password`: the password does not open
// it (a tampered blob looks the same); `wallet`: it opened, but is not a wallet
// the page can read.
export type LegacyWalletProblem = 'blob' | 'password' | 'wallet';

export class LegacyWalletError extends Error {
  readonly problem: LegacyWalletProblem;

  constructor(problem: LegacyWalletProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

// A channel key as the wallet holds it. `claimId` only where the wallet names
// one (the oldest wallets key `certificates` by claim ID).
export type WalletKey = { claimId?: string; privateKeyHex: string; publicKeyCompressed: string };

// The parent of an account's deterministic channel keys, `m/2`.
type ChannelBranch = { key: Uint8Array; chainCode: Uint8Array };

export type LegacyWallet = { keys: Array<WalletKey>; branches: Array<ChannelBranch> };

// A channel key checked against its claim: its public key is the claim's.
export type LegacyChannelKey = {
  claimId: string;
  name: string;
  address: string;
  privateKeyHex: string;
  publicKeyCompressed: string;
};

const MAX_WALLET_BYTES = 32 * 1024 * 1024;
const MAX_BLOB_CHARACTERS = Math.ceil((MAX_WALLET_BYTES * 4) / 3) + 64;
// lbry-sdk writes `s:8192:16:1:` (16 MiB). The header names the cost, so a
// blob may ask for another, up to twice that memory and four passes.
const MAX_SCRYPT_MEMORY = 32 * 1024 * 1024;
// How many of an account's deterministic channel keys to try. The SDK takes
// them in order, so a channel's key is near the start.
const CHANNEL_KEY_SCAN = 256;
const SECP256K1_ORDER = secp256k1.Point.Fn.ORDER;
const SECP256K1_OID = '2b8104000a';
const EC_PUBLIC_KEY_OID = '2a8648ce3d0201';

// ── Opening the wallet ──────────────────────────────────────────────────────

// Each password in turn, as the old page did: empty, then the one the
// `saved_password` cookie holds, then the one the user types. The first that
// opens the blob is the wallet password.
export async function openLegacyWallet(
  blob: string,
  passwords: Array<string | null | undefined>
): Promise<LegacyWallet> {
  for (const password of new Set(passwords.filter((value): value is string => typeof value === 'string'))) {
    let wallet: unknown;
    try {
      wallet = await decryptWallet(blob, password);
    } catch (error) {
      if (error instanceof LegacyWalletError && error.problem === 'password') continue;
      throw error;
    }
    return walletKeys(wallet, password);
  }
  throw wrongPassword();
}

// `better_aes_decrypt` of lbry-sdk: base64 of `s:N:r:p:`, a 16-byte IV that
// is also the scrypt salt, and AES-256-CBC. `Wallet.pack` deflates the JSON
// (zlib, first byte 0x78) before it encrypts; the bare primitive does not.
export async function decryptWallet(blob: string, password: string): Promise<unknown> {
  const { cost, iv, ciphertext } = walletCipher(blob);
  const secret = await scryptAsync(utf8(password), iv, { ...cost, dkLen: 32, maxmem: 2 * MAX_SCRYPT_MEMORY });
  let plain = await aesCbcDecrypt(secret, iv, ciphertext).catch(() => {
    throw wrongPassword();
  });
  if (plain[0] === 0x78) plain = await inflate(plain);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
  } catch {
    throw wrongPassword();
  }
}

function walletCipher(blob: string) {
  const text = String(blob ?? '').replace(/\s+/g, '');
  if (!text || text.length > MAX_BLOB_CHARACTERS || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw notAWallet();
  const data = base64Bytes(text);
  // The header is the first four fields; the IV may hold a colon.
  const fields: Array<string> = [];
  let start = 0;
  for (let index = 0; fields.length < 4 && index < Math.min(data.length, 64); index++) {
    if (data[index] !== 0x3a) continue;
    fields.push(String.fromCharCode(...data.subarray(start, index)));
    start = index + 1;
  }
  const [scheme, ...numbers] = fields;
  if (fields.length < 4 || scheme !== 's' || !numbers.every((value) => /^[1-9][0-9]{0,6}$/.test(value))) {
    throw notAWallet();
  }
  const [N, r, p] = numbers.map(Number);
  if ((N & (N - 1)) !== 0 || N < 2 || 128 * N * r > MAX_SCRYPT_MEMORY || p > 4) {
    throw new LegacyWalletError('blob', `Unexpected wallet encryption cost s:${N}:${r}:${p}`);
  }
  const iv = data.slice(start, start + 16);
  const ciphertext = data.slice(start + 16);
  if (iv.length !== 16 || !ciphertext.length || ciphertext.length % 16) throw notAWallet();
  return { cost: { N, r, p }, iv, ciphertext };
}

async function aesCbcDecrypt(secret: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', buffer(secret), 'AES-CBC', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: buffer(iv) }, key, buffer(ciphertext)));
}

// The blob is the user's to open, so its plaintext is capped like its size.
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([buffer(bytes)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch {
      throw wrongPassword();
    }
    if (next.done) return concat(...chunks);
    size += next.value.length;
    if (size > MAX_WALLET_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new LegacyWalletError('wallet', 'The wallet is larger than any Odysee wallet.');
    }
    chunks.push(next.value);
  }
}

// ── Reading the wallet ──────────────────────────────────────────────────────

type WalletAccount = {
  certificates: Array<[string, string]>;
  encrypted: boolean;
  privateKey?: string;
};

// A malformed shape is refused, never taken for a wallet without channels.
function walletAccounts(wallet: unknown): Array<WalletAccount> {
  if (!isPlainObject(wallet)) throw malformed('expected an object');
  if (wallet.accounts !== undefined && !Array.isArray(wallet.accounts)) throw malformed('`accounts` must be a list');
  return ((wallet.accounts as Array<unknown>) || []).map((account) => {
    if (!isPlainObject(account)) throw malformed('an account must be an object');
    const { certificates } = account;
    if (certificates !== undefined && !isPlainObject(certificates)) throw malformed('`certificates` must be a map');
    const entries = Object.entries(certificates || {});
    if (entries.some(([, pem]) => typeof pem !== 'string' || !pem.startsWith('-----BEGIN'))) {
      throw malformed('a certificate must be a PEM key');
    }
    return {
      certificates: entries as Array<[string, string]>,
      encrypted: account.encrypted === true,
      privateKey: typeof account.private_key === 'string' ? account.private_key : undefined,
    };
  });
}

async function walletKeys(wallet: unknown, password: string): Promise<LegacyWallet> {
  const accounts = walletAccounts(wallet);
  const keys = accounts.flatMap(({ certificates }) =>
    certificates.map(([label, pem]) => {
      const claimId = label.toLowerCase();
      return { ...(isLegacyChannelId(claimId) && { claimId }), ...channelKeyFromPem(pem) };
    })
  );
  const branches = (await Promise.all(accounts.map((account) => channelBranch(account, password)))).filter(Boolean);
  return { keys, branches };
}

// The secp256k1 key of a channel certificate: SEC1 (`EC PRIVATE KEY`, the
// `ecdsa` library's form) or PKCS #8 (`PRIVATE KEY`, coincurve's). Any other
// curve is refused, and so is a public key that is not the private key's.
export function channelKeyFromPem(pem: string): { privateKeyHex: string; publicKeyCompressed: string } {
  const match = /^-----BEGIN (EC )?PRIVATE KEY-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END \1PRIVATE KEY-----\s*$/.exec(
    String(pem).trim()
  );
  if (!match) throw malformed('a certificate must be a PEM private key');
  let sec1 = base64Bytes(match[2].replace(/\s+/g, ''));
  try {
    if (!match[1]) {
      const [version, algorithm, privateKey] = derChildren(der(sec1, 0x30));
      const [kind, curve] = derChildren(der(algorithm, 0x30));
      if (
        !['00', '01'].includes(bytesToHex(der(version, 0x02))) ||
        bytesToHex(der(kind, 0x06)) !== EC_PUBLIC_KEY_OID ||
        bytesToHex(der(curve, 0x06)) !== SECP256K1_OID
      ) {
        throw new Error('not a secp256k1 key');
      }
      sec1 = der(privateKey, 0x04);
    }
    const [version, scalar, ...rest] = derChildren(der(sec1, 0x30));
    const d = der(scalar, 0x04);
    if (bytesToHex(der(version, 0x02)) !== '01' || d.length > 32) throw new Error('not an EC private key');
    const privateKey = new Uint8Array(32);
    privateKey.set(d, 32 - d.length);
    if (!secp256k1.utils.isValidSecretKey(privateKey)) throw new Error('invalid scalar');
    const publicKey = secp256k1.getPublicKey(privateKey, true);
    for (const field of rest) {
      if (field[0] === 0xa0 && bytesToHex(der(der(field, 0xa0), 0x06)) !== SECP256K1_OID) {
        throw new Error('not a secp256k1 key');
      }
      if (field[0] === 0xa1) {
        const point = der(der(field, 0xa1), 0x03);
        if (
          point[0] !== 0 ||
          !secp256k1.Point.fromBytes(point.subarray(1)).equals(secp256k1.Point.fromBytes(publicKey))
        )
          throw new Error('the public key is not the private key’s');
      }
    }
    return { privateKeyHex: bytesToHex(privateKey), publicKeyCompressed: bytesToHex(publicKey) };
  } catch (error) {
    throw malformed(`not a secp256k1 channel key (${error instanceof Error ? error.message : error})`);
  }
}

// An account holds its key as an extended private key (`private_key`, which
// lbry-sdk always writes), encrypted with the wallet password (`aes_encrypt`)
// in an encrypted account. Its channel keys are its children `m/2/<n>`. A
// wallet whose account key cannot be read has only its certificates.
async function channelBranch(account: WalletAccount, password: string): Promise<ChannelBranch | null> {
  if (!account.privateKey) return null;
  const text = account.encrypted
    ? await aesDecryptText(password, account.privateKey).catch(() => '')
    : account.privateKey;
  const root = extendedPrivateKey(text);
  return root && childKey(root, 2);
}

// `aes_encrypt` of lbry-sdk: base64 of the IV and AES-256-CBC under
// SHA-256(SHA-256(password)).
async function aesDecryptText(password: string, value: string): Promise<string> {
  const data = base64Bytes(value.replace(/\s+/g, ''));
  const secret = sha256(sha256(utf8(password)));
  const plain = await aesCbcDecrypt(secret, data.slice(0, 16), data.slice(16));
  return new TextDecoder('utf-8', { fatal: true }).decode(plain);
}

// A BIP-32 extended private key in Base58Check: version, depth, parent,
// index, chain code, then 0 and the key.
function extendedPrivateKey(text: string): ChannelBranch | null {
  const bytes = base58Check(text.trim());
  if (bytes?.length !== 78 || bytes[45] !== 0) return null;
  const key = bytes.slice(46);
  return secp256k1.utils.isValidSecretKey(key) ? { key, chainCode: bytes.slice(13, 45) } : null;
}

// BIP-32 private derivation of a normal (not hardened) child, as
// `PrivateKey.child` does it.
export function childKey({ key, chainCode }: ChannelBranch, index: number): ChannelBranch {
  const data = concat(secp256k1.getPublicKey(key, true), Uint8Array.of(index >>> 24, index >>> 16, index >>> 8, index));
  const digest = hmac(sha512, chainCode, data);
  const tweak = bigint(digest.subarray(0, 32));
  const child = (tweak + bigint(key)) % SECP256K1_ORDER;
  if (tweak >= SECP256K1_ORDER || child === 0n) throw new Error('Invalid BIP-32 child');
  return { key: scalarBytes(child), chainCode: digest.slice(32) };
}

// ── Matching keys to channels ───────────────────────────────────────────────

// The key of each channel named, where the wallet holds the key whose public
// key is the one in the channel's claim on the node. Claim IDs come from
// `channel_list` and from the wallet; neither is trusted, as the claim decides.
// A failed read of a claim is an error, not a channel left out.
export async function legacyChannelKeys(
  wallet: LegacyWallet,
  claimIds: Array<string>,
  readChannel: (claimId: string) => Promise<LegacyChannel | null>
): Promise<Array<LegacyChannelKey>> {
  const named = wallet.keys.flatMap((key) => (key.claimId ? [key.claimId] : []));
  const ids = [...new Set([...claimIds.map((id) => String(id).toLowerCase()), ...named])].filter(isLegacyChannelId);
  const channels = (await Promise.all(ids.map(readChannel))).filter(Boolean);
  const held = new Map(wallet.keys.map((key) => [key.publicKeyCompressed, key.privateKeyHex]));
  const missing = () => channels.some((channel) => !held.has(channel.public_key));
  for (const branch of wallet.branches) {
    for (let index = 0; index < CHANNEL_KEY_SCAN && missing(); index++) {
      const { key } = childKey(branch, index);
      held.set(bytesToHex(secp256k1.getPublicKey(key, true)), bytesToHex(key));
    }
  }
  return channels.flatMap((channel) =>
    held.has(channel.public_key)
      ? [
          {
            claimId: channel.id,
            name: channel.name,
            address: channel.owner,
            privateKeyHex: held.get(channel.public_key),
            publicKeyCompressed: channel.public_key,
          },
        ]
      : []
  );
}

// ── The legacy calls ────────────────────────────────────────────────────────

// The old page sent the SDK's `sync_hash`; the service replies with the
// wallet only when the hash differs from its own. With no SDK the page sends
// a hash no wallet has. UNVERIFIED against the production service (17 Dec):
// a real account must show that this returns `data`.
export const LEGACY_SYNC_HASH = '0'.repeat(64);
const NO_HOSTED_WALLET = 'no wallet found for this user';

// The encrypted wallet (base64), as `Lbryio.call('sync', 'get', …)` fetched
// it: a form POST with the token in the body, never in the URL. Null when the
// service holds no wallet for the user.
export async function fetchLegacyWalletBlob(apiUrl: string, authToken: string): Promise<string | null> {
  const { wallet } = legacyMigrationUrls({ lbryApiUrl: apiUrl });
  if (!wallet || !authToken) throw new Error('No Odysee session to move.');
  const response = await fetch(wallet, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ auth_token: authToken, hash: LEGACY_SYNC_HASH }).toString(),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const reply = await response.json().catch(() => null);
  if (reply?.error === NO_HOSTED_WALLET) return null;
  if (!response.ok || !reply || reply.success === false) {
    throw new Error(`Odysee did not return your wallet (${reply?.error || response.status}).`);
  }
  const data = reply.data?.data;
  if (typeof data !== 'string' || !data) throw new Error('Odysee returned no wallet data.');
  return data;
}

// The claim IDs of the account's channels, from the SDK proxy as the old page
// asked for them (`Lbry.channel_list`), the token in a header. Locators only.
export async function fetchLegacyChannelIds(proxyUrl: string, authToken: string): Promise<Array<string>> {
  const { channels } = legacyMigrationUrls({ proxyUrl });
  if (!channels || !authToken) throw new Error('No Odysee session to move.');
  const response = await fetch(channels, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json-rpc', 'X-Lbry-Auth-Token': authToken },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'channel_list',
      params: { page: 1, page_size: 99999 },
      id: Date.now(),
    }),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  const reply = await response.json().catch(() => null);
  const error = reply?.error || reply?.result?.error;
  if (!response.ok || error || !Array.isArray(reply?.result?.items)) {
    throw new Error(`Odysee did not list your channels (${error?.message || error || response.status}).`);
  }
  return reply.result.items.map((item: any) => String(item?.claim_id || '').toLowerCase()).filter(isLegacyChannelId);
}

// ── The beta's Gateway Wallet ───────────────────────────────────────────────

export type GatewayWalletKey = { address: string; jwk: JsonWebKey };

// The node-held keys the browser's cookie names, from stock `~secret@1.0`,
// requested as the old page did (`ownerWalletKeyfile`): bundled, or the node
// would write each key to its cache. Empty when the cookie names none.
export async function exportGatewayWallets(node: string): Promise<Array<GatewayWalletKey>> {
  const response = await fetch(`${node}/~secret@1.0/export`, {
    method: 'POST',
    credentials: 'include',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'accept-bundle': 'true' },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  if (!response.ok) {
    if (/No wallets found/.test(text)) return [];
    throw new Error(`The node could not export the Gateway Wallet (${response.status}).`);
  }
  let exported: any;
  try {
    exported = JSON.parse(text);
  } catch {
    throw new Error('The node returned an unreadable Gateway Wallet.');
  }
  const entries = Array.isArray(exported) ? exported : exported?.wallet ? [exported] : Object.values(exported || {});
  const keys: Array<GatewayWalletKey> = [];
  for (const entry of entries) {
    if (typeof entry?.wallet !== 'string') continue;
    const full = withRsaPrimes(JSON.parse(entry.wallet));
    const { kty, n, e, d, p, q, dp, dq, qi } = full;
    if (kty !== 'RSA' || !n || !d) throw new Error('The Gateway Wallet is not an Arweave key.');
    const address = await rsaAddress(n);
    if (entry.address && entry.address !== address) throw new Error('The Gateway Wallet does not match its address.');
    if (!keys.some((key) => key.address === address)) {
      keys.push({ address, jwk: { kty, n, e, d, p, q, dp, dq, qi } });
    }
  }
  return keys;
}

// An Arweave account's address: the base64url SHA-256 of its modulus.
export async function rsaAddress(n: string): Promise<string> {
  const modulus = base64UrlToBytes(n);
  if (!modulus?.length) throw new Error('Invalid RSA modulus');
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', modulus)));
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function wrongPassword() {
  return new LegacyWalletError('password', 'This password does not open your Odysee wallet.');
}

function notAWallet() {
  return new LegacyWalletError('blob', 'Odysee returned something that is not a wallet.');
}

function malformed(reason: string) {
  return new LegacyWalletError('wallet', `Malformed wallet: ${reason}.`);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// One DER element of the given tag at the start of `bytes`: its contents.
function der(bytes: Uint8Array, tag: number): Uint8Array {
  const { contents } = derElement(bytes, 0);
  if (bytes[0] !== tag) throw new Error('unexpected DER element');
  return contents;
}

function derElement(bytes: Uint8Array, offset: number) {
  let length = bytes[offset + 1];
  let start = offset + 2;
  if (length === undefined) throw new Error('truncated DER');
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 2) throw new Error('unsupported DER length');
    length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + bytes[start + index];
    start += count;
  }
  const end = start + length;
  if (end > bytes.length) throw new Error('truncated DER');
  return { contents: bytes.subarray(start, end), element: bytes.subarray(offset, end), end };
}

// The elements of a constructed DER value, each with its tag and length.
function derChildren(contents: Uint8Array): Array<Uint8Array> {
  const children = [];
  for (let offset = 0; offset < contents.length; ) {
    const { element, end } = derElement(contents, offset);
    children.push(element);
    offset = end;
  }
  return children;
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Check(text: string): Uint8Array | null {
  if (!text || /[^1-9A-HJ-NP-Za-km-z]/.test(text)) return null;
  let value = 0n;
  for (const char of text) value = value * 58n + BigInt(BASE58.indexOf(char));
  let hex = value ? value.toString(16) : '';
  if (hex.length % 2) hex = '0' + hex;
  // Each leading `1` is a zero byte.
  const leading = text.length - text.replace(/^1+/, '').length;
  const bytes = new Uint8Array(leading + hex.length / 2);
  for (let index = 0; index < hex.length / 2; index++) {
    bytes[leading + index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  if (bytes.length < 5) return null;
  const payload = bytes.slice(0, -4);
  const check = sha256(sha256(payload)).subarray(0, 4);
  return check.every((byte, index) => byte === bytes[bytes.length - 4 + index]) ? payload : null;
}

function base64Bytes(text: string): Uint8Array {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    throw notAWallet();
  }
}

function bigint(bytes: Uint8Array): bigint {
  return BigInt('0x' + (bytesToHex(bytes) || '0'));
}

function scalarBytes(value: bigint): Uint8Array {
  const hex = value.toString(16).padStart(64, '0');
  return Uint8Array.from(hex.match(/../g), (byte) => parseInt(byte, 16));
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concat(...parts: Array<Uint8Array>): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((offset, part) => (bytes.set(part, offset), offset + part.length), 0);
  return bytes;
}

// The exact bytes of a view, which may share a larger buffer.
function buffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
