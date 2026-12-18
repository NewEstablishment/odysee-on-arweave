// WeaveMail 1.0 envelope primitives, vendored from the shared client in
// permaweb/PermawebOS-Browser (src/api/mail/weavemailAdapter.ts @ 7fbe8b95,
// PR #61). The page seals with the recipient account's public key; only the
// account's wallet unwraps the content key. `key-wrap` records how the key
// was wrapped, which is how the wallet unwraps it:
// - `rsa-oaep`: RSA-OAEP SHA-256, no label (Wander).
// - `rsa-oaep-permawebos`: RSA-OAEP SHA-256, labelled as PermawebOS labels a
//   page's ciphertext (`permawebos:dapp-oaep:v1:` then the page's label).
// - `ecies-secp256k1`: PermawebOS `ECIES-secp256k1` v1 for secp256k1 keys.
export const WEAVEMAIL_FORMAT = 'weavemail@1.0';
export const ENVELOPE_LABEL = new TextEncoder().encode('odysee-private-v1');
export const KEY_WRAPS = ['rsa-oaep', 'rsa-oaep-permawebos', 'ecies-secp256k1'] as const;

const GCM_TAG_BYTES = 16;
const OAEP_LABEL_PREFIX = 'permawebos:dapp-oaep:v1:';
const ECIES_INFO_PREFIX = 'permawebos:dapp-ecies:v1:';
// The wrapped content key is its base64url text: 43 bytes.
const ECIES_WRAPPED_BYTES = 33 + 12 + 43 + GCM_TAG_BYTES;

export type KeyWrap = (typeof KEY_WRAPS)[number];

export type WeavemailEnvelope = {
  ciphertext: string;
  encrypted_key: string;
  encrypted_iv: string;
  encrypted_tag: string;
  key_wrap: KeyWrap;
};

// The account's public key: an RSA modulus, or a 33-byte compressed
// secp256k1 key.
export type EnvelopeRecipient = { publicKey: Uint8Array; wrap: KeyWrap };
export type Unwrap = (wrapped: Uint8Array, wrap: KeyWrap) => Promise<Uint8Array>;

export async function encryptWeavemailEnvelope(
  plaintext: string,
  recipient: EnvelopeRecipient,
  maxPlaintextBytes: number
): Promise<WeavemailEnvelope> {
  const plaintextBytes = new TextEncoder().encode(plaintext);
  if (!plaintextBytes.length || plaintextBytes.length > maxPlaintextBytes) {
    throw new Error('WeaveMail plaintext is empty or exceeds the allowed size');
  }
  const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintextBytes));
  const exportedAesKey = new Uint8Array(await crypto.subtle.exportKey('raw', aesKey));
  const encodedAesKey = new TextEncoder().encode(bytesToBase64Url(exportedAesKey));
  return {
    ciphertext: bytesToBase64Url(sealed.slice(0, -GCM_TAG_BYTES)),
    encrypted_key: bytesToBase64Url(await wrapKey(encodedAesKey, recipient)),
    encrypted_iv: bytesToBase64Url(iv),
    encrypted_tag: bytesToBase64Url(sealed.slice(-GCM_TAG_BYTES)),
    key_wrap: recipient.wrap,
  };
}

export async function decryptWeavemailEnvelope(
  source: WeavemailEnvelope,
  unwrap: Unwrap,
  maxPlaintextBytes: number
): Promise<string> {
  const envelope = normalizeWeavemailEnvelope(source, maxPlaintextBytes);
  if (!envelope) throw new Error('WeaveMail envelope is invalid');
  try {
    const encodedAesKey = await unwrap(base64UrlToBytes(envelope.encrypted_key), envelope.key_wrap);
    const aesKeyBytes = base64UrlToBytes(new TextDecoder('utf-8', { fatal: true }).decode(encodedAesKey));
    if (aesKeyBytes.length !== 32) throw new Error('Invalid WeaveMail content key');
    const aesKey = await crypto.subtle.importKey('raw', aesKeyBytes, { name: 'AES-GCM', length: 256 }, false, [
      'decrypt',
    ]);
    const ciphertext = base64UrlToBytes(envelope.ciphertext);
    const tag = base64UrlToBytes(envelope.encrypted_tag);
    const sealed = new Uint8Array(ciphertext.length + tag.length);
    sealed.set(ciphertext);
    sealed.set(tag, ciphertext.length);
    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlToBytes(envelope.encrypted_iv) }, aesKey, sealed)
    );
    if (!plaintext.length || plaintext.length > maxPlaintextBytes) throw new Error('Invalid WeaveMail plaintext size');
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } catch (error) {
    // A locked wallet that needs a click says so (`user-action-required`).
    if ((error as { code?: unknown })?.code === 'user-action-required') throw error;
    throw new Error('WeaveMail ciphertext failed authentication');
  }
}

async function wrapKey(key: Uint8Array<ArrayBuffer>, { publicKey, wrap }: EnvelopeRecipient): Promise<Uint8Array> {
  if (wrap === 'ecies-secp256k1') return eciesWrap(publicKey, key, ENVELOPE_LABEL);
  const rsa = { name: 'RSA-OAEP', hash: 'SHA-256' };
  const jwk = { kty: 'RSA', e: 'AQAB', n: bytesToBase64Url(publicKey), alg: 'RSA-OAEP-256', ext: true };
  const recipientKey = await crypto.subtle.importKey('jwk', jwk, rsa, false, ['encrypt']);
  const label = wrap === 'rsa-oaep-permawebos' ? concat(utf8(OAEP_LABEL_PREFIX), ENVELOPE_LABEL) : undefined;
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP', ...(label && { label }) }, recipientKey, key));
}

// PermawebOS `ECIES-secp256k1` v1: an ephemeral key E, the x-coordinate S of
// the shared point, k = HKDF-SHA256(S, salt E, info prefix ‖ label), then
// E ‖ iv ‖ AES-256-GCM(k, iv, plaintext) with its tag.
export async function eciesWrap(
  publicKey: Uint8Array,
  plaintext: Uint8Array<ArrayBuffer>,
  label: Uint8Array,
  ephemeral?: Uint8Array,
  iv = crypto.getRandomValues(new Uint8Array(12))
): Promise<Uint8Array> {
  const { secp256k1 } = await import('@noble/curves/secp256k1.js');
  const secret = ephemeral || secp256k1.utils.randomSecretKey();
  const ephemeralKey = secp256k1.getPublicKey(secret, true);
  const shared = secp256k1.getSharedSecret(secret, publicKey, true).slice(1);
  const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: ephemeralKey, info: concat(utf8(ECIES_INFO_PREFIX), label) },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  return concat(ephemeralKey, iv, sealed);
}

export function normalizeWeavemailEnvelope(source: any, maxCiphertextBytes: number): WeavemailEnvelope | null {
  const envelope = {
    ciphertext: String(value(source, 'ciphertext', 'data') || ''),
    encrypted_key: String(value(source, 'encrypted-key', 'encrypted_key') || ''),
    encrypted_iv: String(value(source, 'encrypted-iv', 'encrypted_iv') || ''),
    encrypted_tag: String(value(source, 'encrypted-tag', 'encrypted_tag') || ''),
    key_wrap: String(value(source, 'key-wrap', 'key_wrap') || '') as KeyWrap,
  };
  const [minimum, maximum] =
    envelope.key_wrap === 'ecies-secp256k1' ? [ECIES_WRAPPED_BYTES, ECIES_WRAPPED_BYTES] : [256, 1024];
  return KEY_WRAPS.includes(envelope.key_wrap) &&
    encodedBytes(envelope.ciphertext, 1, maxCiphertextBytes) &&
    encodedBytes(envelope.encrypted_key, minimum, maximum) &&
    encodedBytes(envelope.encrypted_iv, 12, 12) &&
    encodedBytes(envelope.encrypted_tag, GCM_TAG_BYTES, GCM_TAG_BYTES)
    ? envelope
    : null;
}

export function encodedBytes(value: string, minimum: number, maximum: number): boolean {
  try {
    const decoded = base64UrlToBytes(value);
    return decoded.length >= minimum && decoded.length <= maximum;
  } catch {
    return false;
  }
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!value || !/^[0-9A-Za-z_-]+$/.test(value)) throw new Error('Invalid base64url value');
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/') + padding);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function concat(...parts: Array<Uint8Array>): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((offset, part) => (bytes.set(part, offset), offset + part.length), 0);
  return bytes;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function value(source: any, ...keys: Array<string>) {
  for (const key of keys) {
    const candidate = source?.[key];
    if (candidate !== undefined && candidate !== null) return candidate;
  }
  return undefined;
}
