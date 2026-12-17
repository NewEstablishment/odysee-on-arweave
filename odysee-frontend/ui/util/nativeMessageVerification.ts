import { Buffer } from 'buffer';
import type { DataItem } from 'warp-arbundles';
import { sha256 } from './nativeHls.ts';
import { isMessageLink } from './nativeWrite.mjs';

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
  rawData: Uint8Array;
  // The signer's account address (`ownerAddress`). `committers` name it as
  // the node does, which its queries take: a type-3 signer is a `did:pkh`.
  owner: string;
  committers: Array<string>;
};

// The node's reply for a message ID in the form that an `accept` value asks
// for: `application/ans104`, `application/tx`, or `*/*` for its HTTP form.
export type MessageReader = (messageId: string, accept: string) => Promise<Response | null>;

export type NativeMessageVerificationDependencies = {
  // The signed ANS-104 bytes alone. Other formats need `read`.
  loadItem?: (messageId: string) => Promise<ArrayBuffer | null>;
  read?: MessageReader;
};

export type MessageFormat = 'ans104' | 'tx' | 'httpsig' | 'unsigned';

export type MessageVerification = {
  messageId: string;
  verified: boolean;
  format: MessageFormat | null;
  committers: Array<string>;
  owner?: string;
  // The signed fields, when the page can read them all.
  payload?: NativeMessagePayload;
  rawData?: Uint8Array;
  // Unsigned: whether the ID is the ID of the fields that came with it.
  idMatches?: boolean;
};

export async function verifyNativeMessage(
  messageId: string,
  dependencies: NativeMessageVerificationDependencies
): Promise<VerifiedNativeMessage | null> {
  const { loadItem, read = itemReader(loadItem) } = dependencies;
  const verification = await verifyMessage(messageId, { read });
  if (!verification.verified || !verification.payload) return null;
  const { payload, rawData, owner, committers } = verification;
  return { messageId: verification.messageId, payload, rawData, owner, committers };
}

function itemReader(loadItem: NativeMessageVerificationDependencies['loadItem']): MessageReader {
  return async (id, accept) => {
    if (accept !== ANS104) return null;
    const bytes = await loadItem(id);
    return bytes?.byteLength ? new Response(bytes) : null;
  };
}

const ANS104 = 'application/ans104';

// Verify the message of an ID from the bytes and headers that the node serves,
// whatever the format of the commitment that the ID names: an ANS-104 item
// (`ans104@1.0`), an Arweave transaction (`tx@1.0`), or an HTTP message
// signature (`httpsig@1.0`). An unsigned message is never verified.
export async function verifyMessage(
  messageId: string,
  { read }: { read: MessageReader }
): Promise<MessageVerification> {
  const id = String(messageId || '').replace(/^\/+/, '');
  const unverified = (format: MessageFormat = null) => ({ messageId: id, verified: false, format, committers: [] });
  if (!/^[\w-]{43}$/.test(id)) return unverified();

  try {
    // An item is the node's own form for page records: one read verifies them.
    const item = await read(id, ANS104);
    if (item?.ok) {
      const verification = await verifyItem(id, new Uint8Array(await item.arrayBuffer()));
      if (verification) return verification;
    }
    // The node converts any other message to an unsigned item. Its HTTP form
    // names the format of each commitment and carries HTTP signatures.
    const message = await read(id, '*/*');
    if (!message?.ok) return unverified();
    const commitment = await findCommitment(id, message.headers);
    if (!commitment) return unverified();
    if (commitment.alg.startsWith('tx@1.0/')) {
      await message.body?.cancel();
      const tx = await read(id, 'application/tx');
      return tx?.ok ? await verifyTx(id, await tx.json()) : unverified('tx');
    }
    return await verifyHttpsig(id, commitment, message);
  } catch (_error) {
    return unverified();
  }
}

// An ANS-104 item, checked as `ar_bundles:verify_item/1` checks it. Null for
// bytes that are not the item of the ID, such as an unsigned conversion.
async function verifyItem(id: string, bytes: Uint8Array): Promise<MessageVerification | null> {
  const { DataItem } = await import('warp-arbundles');
  const item = new DataItem(Buffer.from(bytes));
  try {
    if ((await item.id) !== id) return null;
  } catch (_error) {
    return null;
  }
  const verification: MessageVerification = { messageId: id, verified: false, format: 'ans104', committers: [] };
  const tags = item.tags;
  if (tags.length > 128 || tags.some(({ name, value }) => utf8(name).length > 1024 || utf8(value).length > 3072)) {
    return verification;
  }
  const committer = await itemCommitter(item).catch(() => null);
  if (!committer) return verification;
  const owner = item.signatureType === 3 ? await ownerAddress(item.rawOwner, 3) : committer;
  return signed(verification, committer, item.rawData, () => signedFields(item, DataItem), owner);
}

// The address of the account that signed an item, as wallets name it: the
// base64url SHA-256 of the RSA modulus (type 1), or of the compressed
// secp256k1 key for the 65-byte uncompressed owner of type 3.
export function ownerAddress(owner: Uint8Array, signatureType: number): Promise<string> {
  if (signatureType !== 3) return hashId(owner);
  if (owner.length !== 65 || owner[0] !== 4) throw new Error('Invalid secp256k1 owner');
  return hashId(Uint8Array.of(2 + (owner[64] % 2), ...owner.subarray(1, 33)));
}

// The committer of a verified item, as the kernel names it: the address of
// an Arweave key, or the `did:pkh` label of an Ethereum or Solana account.
async function itemCommitter(item: DataItem): Promise<string | null> {
  const { SignatureConfig } = await import('warp-arbundles');
  const message = new Uint8Array(await item.getSignatureData());
  const signature = new Uint8Array(item.rawSignature);
  const owner = new Uint8Array(item.rawOwner);
  switch (item.signatureType) {
    case SignatureConfig.ARWEAVE:
      return (await rsaPssVerify(owner, 'SHA-256', message, signature)) ? hashId(owner) : null;
    case SignatureConfig.ED25519:
      return (await ed25519Verify(owner, message, signature)) ? hashId(owner) : null;
    case SignatureConfig.ETHEREUM: {
      // EIP-191 `personal_sign` of the deep hash. The owner is the
      // uncompressed key.
      const { keccak_256 } = await import('@noble/hashes/sha3.js');
      const digest = keccak_256(concat(utf8(`\x19Ethereum Signed Message:\n${message.length}`), message));
      const key = await recoverKey(digest, signature);
      if (
        !key ||
        owner[0] !== 4 ||
        !equal(key.toBytes(true), Uint8Array.of(2 + (owner[64] % 2), ...owner.slice(1, 33)))
      )
        return null;
      return ethereumCommitter(owner.subarray(1));
    }
    case SignatureConfig.SOLANA:
      // Solana wallets sign the deep hash as lowercase hex text.
      return (await ed25519Verify(owner, utf8(hex(message)), signature)) ? solanaCommitter(owner) : null;
    case SignatureConfig.TYPEDETHEREUM: {
      // EIP-712 data of a `Bundlr` struct. The owner is the signer's address.
      const address = new TextDecoder().decode(owner);
      if (!/^0x[\da-f]{40}$/i.test(address)) return null;
      const key = await recoverKey(await typedDigest(message, address), signature);
      const committer = key && (await ethereumCommitter(key.toBytes(false).subarray(1)));
      return committer === 'uri-did-pkh-eip155-1-' + address.toLowerCase() ? committer : null;
    }
    default:
      return null;
  }
}

// `secp256k1_nif:typed_ethereum_hash/2`.
async function typedDigest(message: Uint8Array, address: string): Promise<Uint8Array> {
  const { keccak_256 } = await import('@noble/hashes/sha3.js');
  const type = (text: string) => keccak_256(utf8(text));
  const domain = keccak_256(concat(type('EIP712Domain(string name,string version)'), type('Bundlr'), type('1')));
  const struct = keccak_256(
    concat(
      type('Bundlr(bytes Transaction hash,address address)'),
      keccak_256(message),
      new Uint8Array(12),
      Uint8Array.from(address.slice(2).match(/../g), (byte) => parseInt(byte, 16))
    )
  );
  return keccak_256(concat(Uint8Array.of(0x19, 0x01), domain, struct));
}

// The key of an Ethereum signature, `r ‖ s ‖ v` with `v` the recovery ID
// plus 27. As in libsecp256k1, a high S does not verify.
async function recoverKey(digest: Uint8Array, signature: Uint8Array) {
  const { secp256k1 } = await import('@noble/curves/secp256k1.js');
  const recovery = signature[64] - 27;
  if (signature.length !== 65 || recovery < 0 || recovery > 3) return null;
  const parsed = secp256k1.Signature.fromBytes(signature.subarray(0, 64), 'compact');
  return parsed.hasHighS() ? null : parsed.addRecoveryBit(recovery).recoverPublicKey(digest);
}

async function ethereumCommitter(key: Uint8Array): Promise<string> {
  const { keccak_256 } = await import('@noble/hashes/sha3.js');
  return 'uri-did-pkh-eip155-1-0x' + hex(keccak_256(key).subarray(12));
}

// The base58 key in lowercase, then 9 base36 characters holding a bit for
// each of its characters, 1 for a capital, as `hb_committer` labels it.
function solanaCommitter(key: Uint8Array): string {
  let value = BigInt('0x' + (hex(key) || '0'));
  let address = '';
  for (; value > 0n; value /= 58n) address = BASE58[Number(value % 58n)] + address;
  address = '1'.repeat(key.findIndex(Boolean) < 0 ? key.length : key.findIndex(Boolean)) + address;
  const flags = Array.from(address).reduce((bits, char) => bits * 2 + (/[A-Z]/.test(char) ? 1 : 0), 0);
  return 'uri-did-pkh-solana-' + address.toLowerCase() + flags.toString(36).padStart(9, '0');
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// RSA-PSS with the exponent 65537. The kernel reads the salt length from the
// signature and signs with the digest's length; others use none or the most.
async function rsaPssVerify(
  modulus: Uint8Array,
  hash: 'SHA-256' | 'SHA-512',
  message: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  const jwk = { kty: 'RSA', e: 'AQAB', n: base64Url(modulus) };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSA-PSS', hash }, false, ['verify']);
  const digest = hash === 'SHA-256' ? 32 : 64;
  const most = Math.ceil(((key.algorithm as RsaHashedKeyAlgorithm).modulusLength - 1) / 8) - digest - 2;
  for (const saltLength of [digest, 0, most]) {
    if (await crypto.subtle.verify({ name: 'RSA-PSS', saltLength }, key, buffer(signature), buffer(message))) {
      return true;
    }
  }
  return false;
}

async function ed25519Verify(key: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (key.length !== 32 || signature.length !== 64) return false;
  const imported = await crypto.subtle.importKey('raw', buffer(key), 'Ed25519', false, ['verify']);
  return crypto.subtle.verify('Ed25519', imported, buffer(signature), buffer(message));
}

// An Arweave transaction in the node's JSON (`ar_tx:tx_to_json_struct/1`),
// checked as `ar_tx:verify/1` checks it, with its data.
async function verifyTx(id: string, tx: Record<string, any>): Promise<MessageVerification> {
  const verification: MessageVerification = { messageId: id, verified: false, format: 'tx', committers: [] };
  const numbers = [tx.quantity, tx.reward, tx.data_size, tx.denomination ?? '0'];
  if (!numbers.every((value) => /^\d+$/.test(value))) return verification;
  const [quantity, reward, size, denomination] = numbers.map((value) => BigInt(value).toString());
  const [owner, target, anchor, data, dataRoot, signature] = [
    tx.owner,
    tx.target,
    tx.last_tx,
    tx.data,
    tx.data_root,
    tx.signature,
  ].map(fromBase64Url);
  const tags = (tx.tags || []).map(({ name, value }) => [fromBase64Url(name), fromBase64Url(value)]);
  const format = Number(tx.format);
  // An ECDSA transaction has no owner. Its signature recovers some key for
  // any fields, so its ID, the hash of the signature, does not name them.
  if (
    !owner.length ||
    tx.id !== id ||
    (await hashId(signature)) !== id ||
    ('denomination' in tx && denomination === '0')
  ) {
    return verification;
  }

  let signatureData: Uint8Array;
  if (format === 2) {
    const fields = [utf8('2'), owner, target, utf8(quantity), utf8(reward), anchor, tags, utf8(size), dataRoot];
    if (denomination !== '0') fields.unshift(utf8(denomination));
    signatureData = await deepHash(fields);
  } else if (format === 1 && denomination === '0') {
    signatureData = concat(owner, target, data, utf8(quantity), utf8(reward), anchor, ...tags.flat());
  } else {
    return verification;
  }
  const committer = await hashId(owner);
  if (!(await rsaPssVerify(owner, 'SHA-256', signatureData, signature)) || base64Url(target) === committer) {
    return verification;
  }
  // The signature names the data by its size and Merkle root.
  if (
    format === 2 &&
    (data.length !== Number(size) || (data.length ? !(await hasDataRoot(data, dataRoot)) : dataRoot.length))
  ) {
    return verification;
  }

  const { DataItem } = await import('warp-arbundles');
  const text = new TextDecoder();
  const fields = {
    target: target.length ? base64Url(target) : '',
    rawAnchor: Buffer.from(anchor),
    tags: tags.map(([name, value]) => ({ name: text.decode(name), value: text.decode(value) })),
    rawData: Buffer.from(data),
  };
  return signed(verification, committer, data, () => signedFields(fields, DataItem));
}

const CHUNK_SIZE = 256 * 1024;

// The roots that `ar_tx:verify_v2_data/1` accepts: of arweave-js chunks, whose
// last two are balanced when the last would be under 32 KiB, of fixed chunks,
// and of fixed chunks without the empty last one when the size is a multiple.
async function hasDataRoot(data: Uint8Array, root: Uint8Array): Promise<boolean> {
  const layouts = [chunks(data, true), chunks(data, false)];
  if (data.length % CHUNK_SIZE === 0) layouts.push(layouts[1].filter((chunk) => chunk.length));
  for (const layout of layouts) {
    if (equal(await merkleRoot(layout), root)) return true;
  }
  return false;
}

function chunks(data: Uint8Array, balanced: boolean): Array<Uint8Array> {
  const list = [];
  let rest = data;
  while (rest.length >= CHUNK_SIZE) {
    const next = rest.length - CHUNK_SIZE;
    const size = balanced && next > 0 && next < 32 * 1024 ? Math.ceil(rest.length / 2) : CHUNK_SIZE;
    list.push(rest.subarray(0, size));
    rest = rest.subarray(size);
  }
  list.push(rest);
  return list;
}

// A 32-byte big-endian offset, as `ar_merkle:note_to_binary/1` gives it.
function note(offset: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, index) => (index < 26 ? 0 : (offset / 256 ** (31 - index)) & 255));
}

// `ar_merkle:generate_tree/1` over the chunks' SHA-256 and end offsets.
async function merkleRoot(layout: Array<Uint8Array>): Promise<Uint8Array> {
  const hash = (...parts: Array<Uint8Array>) => digestBytes('SHA-256', concat(...parts));
  let end = 0;
  let row = [];
  for (const chunk of layout) {
    end += chunk.length;
    row.push({ id: await hash(await hash(await hash(chunk)), await hash(note(end))), max: end });
  }
  while (row.length > 1) {
    const next = [];
    for (let index = 0; index < row.length; index += 2) {
      const [left, right] = row.slice(index, index + 2);
      next.push(
        right
          ? { id: await hash(await hash(left.id), await hash(right.id), await hash(note(left.max))), max: right.max }
          : left
      );
    }
    row = next;
  }
  return row[0].id;
}

async function deepHash(value: Uint8Array | Array<any>): Promise<Uint8Array> {
  if (!Array.isArray(value)) {
    return digestBytes(
      'SHA-384',
      concat(await digestBytes('SHA-384', utf8('blob' + value.length)), await digestBytes('SHA-384', value))
    );
  }
  let hash = await digestBytes('SHA-384', utf8('list' + value.length));
  for (const item of value) hash = await digestBytes('SHA-384', concat(hash, await deepHash(item)));
  return hash;
}

type Commitment = {
  alg: string;
  components: Array<string>;
  params: Record<string, string>;
  input: string;
  signature: Uint8Array;
};

// The commitment in a message's HTTP form whose ID is the ID read: the
// SHA-256 of its signature, or the HMAC itself for an unsigned commitment.
async function findCommitment(id: string, headers: Headers): Promise<Commitment | null> {
  const signatures = dictionary(headers.get('signature') || '');
  for (const [name, input] of dictionary(headers.get('signature-input') || '')) {
    const encoded = /^:([\w+/]*=*):$/.exec(signatures.get(name) || '')?.[1];
    const list = /^\(((?:"[^"\\]*"(?: "[^"\\]*")*)?)\)(.*)$/.exec(input);
    const params = list && parameters(list[2]);
    if (!encoded || !params?.alg) continue;
    const signature = fromBase64Url(encoded);
    const commitmentId = params.alg === 'hmac-sha256' ? base64Url(signature) : await hashId(signature);
    if (commitmentId !== id) continue;
    const components = Array.from(list[1].matchAll(/"([^"]*)"/g), (match) => match[1]);
    return { alg: params.alg, components, params, input, signature };
  }
  return null;
}

// The members of an RFC 9651 dictionary, each as the header writes it.
function dictionary(header: string): Map<string, string> {
  const members = new Map<string, string>();
  for (let start = 0; start < header.length; ) {
    const name = /^[ \t]*([a-z*][\w.*-]*)=/.exec(header.slice(start));
    if (!name) break;
    let end = start + name[0].length;
    for (let quoted = false; end < header.length && (quoted || header[end] !== ','); end++) {
      if (quoted && header[end] === '\\') end++;
      else if (header[end] === '"') quoted = !quoted;
    }
    members.set(name[1], header.slice(start + name[0].length, end).trim());
    start = end + 1;
  }
  return members;
}

function parameters(text: string): Record<string, string> | null {
  const params: Record<string, string> = Object.create(null);
  const param = /;([a-z*][\w.*-]*)=(?:"((?:[^"\\]|\\["\\])*)"|([^;"]*))/y;
  while (param.lastIndex < text.length) {
    const match = param.exec(text);
    if (!match) return null;
    params[match[1]] = match[2] === undefined ? match[3] : match[2].replace(/\\(.)/g, '$1');
  }
  return params;
}

// An `httpsig@1.0` commitment, from the signature base that the kernel builds
// (`dev_httpsig:signature_base/3`): each committed component's value, with a
// derived one (`@path`) read from the key of its name, then the parameters.
async function verifyHttpsig(id: string, commitment: Commitment, response: Response): Promise<MessageVerification> {
  const { alg, components, params, input, signature } = commitment;
  const unsigned = alg === 'hmac-sha256';
  const verification: MessageVerification = {
    messageId: id,
    verified: false,
    format: unsigned ? 'unsigned' : alg === 'rsa-pss-sha512' ? 'httpsig' : null,
    committers: [],
    ...(unsigned && { idMatches: false }),
  };
  if (!verification.format) return verification;
  const { headers } = response;
  const body = new Uint8Array(await response.arrayBuffer());
  const lines = [];
  for (const component of components) {
    const value = headers.get(component.replace(/^@/, ''));
    if (value === null) return verification;
    lines.push(`"${component}": ${value}`);
  }
  lines.push(`"@signature-params": ${input}`);
  // Header values are bytes: a fetch gives each byte as one character.
  const base = Uint8Array.from(lines.join('\n'), (char) => char.charCodeAt(0));
  const signsBody = components.includes('content-digest');
  const digest = btoa(String.fromCharCode(...(await digestBytes('SHA-256', body))));
  if (signsBody && headers.get('content-digest') !== `sha-256=:${digest}:`) return verification;
  const fields = () => httpFields(headers, components, signsBody ? body : new Uint8Array());

  if (unsigned) {
    // Stock nodes key unsigned commitments with the public constant `ao`.
    const key = await crypto.subtle.importKey('raw', buffer(utf8('ao')), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
    ]);
    const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, base));
    verification.idMatches = params.keyid === 'hmac:constant:ao' && base64Url(hmac) === id;
    if (!verification.idMatches) return verification;
    verification.rawData = signsBody ? body : new Uint8Array();
    verification.payload = await fields().catch(() => undefined);
    return verification;
  }

  // The `keyid` is the committer of the key, whose address is the hash of the
  // modulus. The kernel requires at least 2048 bits.
  const modulus = fromBase64Url(params['public-key'] || '');
  const committer = await hashId(modulus);
  const keyid = params.keyid || '';
  const leading = modulus.findIndex(Boolean);
  if (
    !/^uri-did-ar-[\da-z-]{43}[\da-z]{9}$/.test(keyid) ||
    ![0, 2].includes(parseInt(keyid.slice(-9), 36) % 8) ||
    committerAddress(keyid) !== committer ||
    (params.committer !== undefined && params.committer !== keyid) ||
    leading < 0 ||
    (modulus.length - leading - 1) * 8 + 32 - Math.clz32(modulus[leading]) < 2048 ||
    !(await rsaPssVerify(modulus, 'SHA-512', base, signature))
  ) {
    return verification;
  }
  return signed(verification, committer, signsBody ? body : new Uint8Array(), fields);
}

// The fields of an HTTP message's commitment: its committed headers, and its
// body under its `ao-body-key` (else `body`) when the digest commits it. A
// multipart body's parts are not read.
async function httpFields(
  headers: Headers,
  components: Array<string>,
  body: Uint8Array
): Promise<NativeMessagePayload> {
  const { DataItem } = await import('warp-arbundles');
  const text = new TextDecoder();
  const value = (name: string) => text.decode(Uint8Array.from(headers.get(name), (char) => char.charCodeAt(0)));
  const tags = [];
  let bodyKey = 'body';
  for (const name of components.map((component) => component.replace(/^@/, ''))) {
    if (name === 'ao-body-key') bodyKey = value(name);
    else if (name !== 'content-digest') tags.push({ name, value: value(name) });
  }
  if (body.length && /^multipart\//i.test(headers.get('content-type') || '')) throw new Error('Multipart signed body');
  tags.push({ name: 'ao-data-key', value: bodyKey });
  return signedFields({ target: '', rawAnchor: Buffer.alloc(0), tags, rawData: Buffer.from(body) }, DataItem);
}

async function signed(
  verification: MessageVerification,
  committer: string,
  rawData: Uint8Array,
  fields: () => NativeMessagePayload | Promise<NativeMessagePayload>,
  owner = committer
): Promise<MessageVerification> {
  Object.assign(verification, { verified: true, committers: [committer], owner, rawData });
  try {
    verification.payload = await fields();
  } catch (_error) {
    // A signed link or an unread part: the signature holds, the fields are
    // not shown.
  }
  return verification;
}

function signedFields(
  item: Pick<DataItem, 'target' | 'rawAnchor' | 'tags' | 'rawData'>,
  Item: typeof DataItem
): NativeMessagePayload {
  const fields: NativeMessagePayload = Object.create(null);
  function add(name: string, value: any) {
    const key = name.toLowerCase();
    if (key in fields || key === 'commitments') throw new Error('Invalid signed field');
    if (isMessageLink(value)) throw new Error('Linked signed field');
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
  function decode(key: string, bytes: Uint8Array) {
    const type = fields['content-type']?.split(';')[0].toLowerCase();
    if (
      (key === 'data' || key === 'body') &&
      type &&
      !type.startsWith('text/') &&
      !/(?:[+/](?:json|xml|javascript)|mpegurl)$/.test(type)
    )
      return bytes;
    try {
      return text.decode(bytes);
    } catch {
      return bytes;
    }
  }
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
      add(key, decode(key, child.rawData));
    }
    delete fields['bundle-format'];
    delete fields['bundle-version'];
    delete fields['bundle-map'];
  } else if (data.length) {
    add(dataKey, decode(dataKey, data));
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

function fromBase64Url(value: string): Uint8Array {
  return Uint8Array.from(
    atob(
      String(value ?? '')
        .replace(/-/g, '+')
        .replace(/_/g, '/')
    ),
    (char) => char.charCodeAt(0)
  );
}

function hashId(bytes: Uint8Array): Promise<string> {
  return sha256(buffer(bytes));
}

async function digestBytes(hash: string, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(hash, buffer(bytes)));
}

// The exact bytes of a view, which may share a larger buffer.
function buffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

function concat(...parts: Array<Uint8Array>): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((offset, part) => (bytes.set(part, offset), offset + part.length), 0);
  return bytes;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function isNativeMessageId(messageId: any): boolean {
  return /^[0-9A-Za-z_-]{41,128}$/.test(String(messageId || ''));
}

export function verifiedNativeOwnerMatches(recordOwner: unknown, activeOwner: unknown): boolean {
  return Boolean(activeOwner && recordOwner === activeOwner);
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

// The URI of the committer of an Arweave address: its label with no key type,
// as commitments and the search index's `signer` name it.
export function committerUri(address: string): string {
  if (!/^[\w-]{43}$/.test(address)) return address;
  const flags = Array.from(address).reduce((bits, char) => bits * 2 + (/[A-Z_]/.test(char) ? 1 : 0), 0);
  return 'uri-did-ar-' + address.toLowerCase().replaceAll('_', '-') + (flags * 8).toString(36).padStart(9, '0');
}
