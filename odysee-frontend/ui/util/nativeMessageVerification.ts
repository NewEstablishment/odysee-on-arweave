import { Buffer } from 'buffer';
import type { DataItem } from 'warp-arbundles';
import { sha256 } from './nativeHls.ts';

// The node may also sign the response hashpath. Only the wallet signs
// the subject. Its single commitment key is the signed message ID.
export function nativeWriteId(message: NativeMessagePayload): string {
  const ids = Object.keys(message?.commitments || {}).filter((id) => {
    const { committer, committed } = message.commitments[id];
    return committer && Array.isArray(committed) && committed.some((key) => key !== 'hashpath');
  });
  if (ids.length !== 1 || !/^[\w-]{43}$/.test(ids[0])) throw new Error('Expected one signed message commitment');
  return ids[0];
}

export type NativeMessagePayload = Record<string, any>;

export type VerifiedNativeMessage<T extends NativeMessagePayload = NativeMessagePayload> = {
  messageId: string;
  payload: T;
  owner: string;
  committers: Array<string>;
};

export type NativeMessageVerificationDependencies = {
  loadItem: (messageId: string) => Promise<ArrayBuffer | null>;
  loadPayload?: (messageId: string) => Promise<NativeMessagePayload | null>;
};

export async function verifyNativeMessage(
  messageId: string,
  dependencies: NativeMessageVerificationDependencies
): Promise<VerifiedNativeMessage | null> {
  const normalizedId = String(messageId || '').replace(/^\/+/, '');
  if (!/^[\w-]{43}$/.test(normalizedId)) return null;

  try {
    const bytes = await dependencies.loadItem(normalizedId);
    if (!bytes?.byteLength) return null;
    const { ArweaveSigner, DataItem, SignatureConfig } = await import('warp-arbundles');
    const item = new DataItem(Buffer.from(bytes));
    // The web driver's RSA verifier takes a base64url modulus. DataItem.verify
    // passes the raw bytes instead. Use the same call as the wallet signer.
    if (
      item.signatureType !== SignatureConfig.ARWEAVE ||
      (await item.id) !== normalizedId ||
      !(await ArweaveSigner.verify(item.owner, await item.getSignatureData(), item.rawSignature))
    )
      return null;

    const owner = await sha256(new Uint8Array(item.rawOwner).buffer);
    const payload = signedFields(item, DataItem);
    // Gateway signs list IDs. Only accept a supplied list after rebuilding
    // that ID from its numbered fields. No other JSON field enters the result.
    let bundle: NativeMessagePayload | undefined;
    for (const key of ['tags', 'languages', 'mentioned-channels']) {
      const link = payload[key];
      if (typeof link !== 'string' || !/^ao:[\w-]{43}$/.test(link)) continue;
      let list: string[] = [];
      if ((await listId(list)) !== link) {
        bundle ??= await dependencies.loadPayload?.(normalizedId);
        list = bundle?.[key];
        if (!Array.isArray(list) || (await listId(list)) !== link) return null;
      }
      payload[key] = list.slice();
    }
    return { messageId: normalizedId, payload, owner, committers: [owner] };
  } catch (_error) {
    return null;
  }
}

function signedFields(item: DataItem, Item: typeof DataItem): NativeMessagePayload {
  const fields: NativeMessagePayload = Object.create(null);
  function add(name: string, value: any) {
    const key = name.toLowerCase();
    if (key in fields || key === 'commitments') throw new Error('Invalid signed field');
    fields[key] = value;
  }
  if (item.target) add('target', item.target);
  if (item.rawAnchor.length) add('anchor', base64Url(item.rawAnchor));
  const tags = item.tags;
  if (!tags.length) throw new Error('Missing signed tags');
  for (const tag of tags) add(tag.name, tag.value);

  const data = item.rawData;
  const dataKey = fields['ao-data-key'] || 'data';
  delete fields['ao-data-key'];
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  if (fields['bundle-map']) {
    // HyperBEAM packs oversized fields (e.g. ciphertext) into a signed
    // bundle. The first child maps field names to the binary children.
    const children = new Map<string, DataItem>();
    // Counts and sizes are 256-bit little-endian integers.
    function lengthAt(start: number) {
      if (data.subarray(start + 6, start + 32).some(Boolean)) throw new Error('Invalid bundle length');
      return data.readUIntLE(start, 6);
    }
    const count = lengthAt(0);
    let offset = 32 + 64 * count;
    for (let i = 0; i < count; i++) {
      const header = 32 + 64 * i;
      const size = lengthAt(header);
      if (offset + size > data.length) throw new Error('Truncated signed bundle');
      const id = base64Url(data.subarray(header + 32, header + 64));
      children.set(id, new Item(data.subarray(offset, offset + size)));
      offset += size;
    }
    if (offset !== data.length) throw new Error('Invalid signed bundle');
    const manifest = children.get(fields['bundle-map']);
    const keys = JSON.parse(text.decode(manifest.rawData));
    for (const [key, id] of Object.entries<string>(keys)) {
      const child = children.get(id);
      if (child.tags[0]?.name !== 'ao-type' || child.tags[0].value !== 'binary') throw new Error('Invalid field');
      add(key, text.decode(child.rawData));
    }
    delete fields['bundle-format'];
    delete fields['bundle-version'];
    delete fields['bundle-map'];
  } else if (data.length) {
    add(dataKey, fields['hls-key'] ? data : text.decode(data));
  }

  // JSON represents atom values as strings and retains their type hint.
  const types = fields['ao-types'];
  if (types) {
    delete fields['ao-types'];
    for (const [, type, keys] of types.matchAll(/([a-z]+)=\(([^)]*)\)/g)) {
      if (type === 'atom') fields['ao-types'] = `atom=(${keys})`;
      for (const [, key] of keys.matchAll(/"([^"]+)"/g)) {
        if (type === 'integer') fields[key] = Number(fields[key]);
        if (type === 'float') {
          const [decimal, exact] = fields[key].split(';binary64="');
          fields[key] = exact ? Buffer.from(exact.slice(0, -1), 'base64').readDoubleBE(0) : Number(decimal);
        }
      }
    }
  }
  return fields;
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function listId(list: string[]): Promise<string> {
  const fields = { 'ao-types': 'list=(".")' };
  list.forEach((value, index) => {
    if (typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error('Invalid list entry');
    fields[index + 1] = value;
  });
  return 'ao:' + (await unsignedId(fields, Object.keys(fields).sort()));
}

// Stock httpsig@1.0 uses a public constant for the unsigned message ID.
export async function unsignedId(fields: Record<string, string>, keys = Object.keys(fields)) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode('ao'), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const names = keys.map((name) => `"${name}"`);
  const lines = keys.map((key, index) => `${names[index]}: ${fields[key]}`);
  lines.push(`"@signature-params": (${names.join(' ')});alg="hmac-sha256";keyid="hmac:constant:ao"`);
  return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(lines.join('\n')))));
}

export function isNativeMessageId(messageId: any): boolean {
  return /^[0-9A-Za-z_-]{41,128}$/.test(String(messageId || ''));
}

export function verifiedNativeOwnerMatches(recordOwner: unknown, activeOwner: unknown): boolean {
  return Boolean(activeOwner && recordOwner === activeOwner);
}

export function nativeMessageVersionRef(): string {
  const cryptoObject = typeof crypto !== 'undefined' ? crypto : undefined;
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID();
  if (cryptoObject?.getRandomValues) {
    const bytes = cryptoObject.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure randomness is unavailable for the native message reference.');
}

// HyperBEAM names an Arweave committer by its DID label, `uri-did-ar-<L><B>`:
// the address in lowercase, then 9 base36 characters whose 43 high bits mark
// each capital (or a `_` written as `-`). Any other form is returned as is.
export function committerAddress(committer: string): string {
  const match = /^uri-did-ar-([0-9a-z-]{43})([0-9a-z]{9})$/.exec(committer);
  if (!match) return committer;
  const flags = Math.floor(parseInt(match[2], 36) / 8);
  return Array.from(match[1], (char, index) => {
    if (Math.floor(flags / 2 ** (42 - index)) % 2 === 0) return char;
    return char === '-' ? '_' : char.toUpperCase();
  }).join('');
}
