import Hex from 'crypto-js/enc-hex.js';
import ripemd160 from 'crypto-js/ripemd160.js';

export function* protoFields(message: Uint8Array) {
  let offset = 0;
  while (offset < message.length) {
    const key = readProtoVarint(message, offset);
    if (!key) return undefined;
    offset = key.offset;
    const number = Math.floor(key.value / 8);
    const wireType = key.value & 7;
    if (wireType === 0) {
      const item = readProtoVarint(message, offset);
      if (!item) return undefined;
      offset = item.offset;
      yield { number, integer: item.value, end: offset };
    } else if (wireType === 1) {
      offset += 8;
      yield { number, end: offset };
    } else if (wireType === 2) {
      const size = readProtoVarint(message, offset);
      if (!size || size.offset + size.value > message.length) return undefined;
      const bytes = message.slice(size.offset, size.offset + size.value);
      offset = size.offset + size.value;
      yield { number, bytes, end: offset };
    } else if (wireType === 5) {
      offset += 4;
      yield { number, end: offset };
    } else {
      return undefined;
    }
  }
  return undefined;
}

export function protoLengthField(message: Uint8Array, fieldNumber: number): Uint8Array | undefined {
  for (const field of protoFields(message)) {
    if (field.number === fieldNumber && field.bytes) return field.bytes;
  }
}

function readProtoVarint(message: Uint8Array, start: number): { value: number; offset: number } | undefined {
  let value = 0;
  let shift = 0;
  let offset = start;
  while (offset < message.length && shift < 35) {
    const byte = message[offset++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, offset };
    shift += 7;
  }
  return undefined;
}

export function claimEnvelope(bytes: Uint8Array): { message: Uint8Array; signedChannelId?: string } {
  if (bytes[0] === 0 && bytes.length > 1) {
    return { message: bytes.slice(1) };
  }

  if (bytes[0] === 1 && bytes.length > 85) {
    return {
      signedChannelId: bytesToHex(Array.from(bytes.slice(1, 21)).reverse()),
      message: bytes.slice(85),
    };
  }

  return { message: bytes };
}

export function hexToBytes(value: any): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function base64UrlToBytes(value: any): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== 'string' || !/^[0-9A-Za-z_-]+$/.test(value)) return null;
  try {
    const padded = value
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '=');
    const decoded = atob(padded);
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

export function bytesToHex(value: Uint8Array | Array<number>): string {
  return Array.from(value)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// A legacy unit's ID is the base64url of its display-order txid bytes.
export function txIdFromTxid(txid: string): string | null {
  const bytes = /^[0-9a-f]{64}$/i.test(txid) ? hexToBytes(txid) : null;
  return bytes && bytesToBase64Url(bytes);
}

export function txidFromTxId(id: string): string | null {
  const bytes = base64UrlToBytes(id);
  return bytes?.length === 32 && bytesToBase64Url(bytes) === id ? bytesToHex(bytes) : null;
}

// LBRY transactions use Bitcoin CompactSize for counts and script sizes.
// Push lengths inside a script use a different encoding.
function reader(bytes: Uint8Array) {
  let offset = 0;
  function take(size: number) {
    if (offset + size > bytes.length) throw new Error('Truncated LBRY transaction');
    const part = bytes.subarray(offset, offset + size);
    offset += size;
    return part;
  }

  function uint(size = 1) {
    const number = take(size).reduceRight((value, byte) => value * 256 + byte, 0);
    if (!Number.isSafeInteger(number)) throw new Error('Invalid LBRY length');
    return number;
  }

  function count() {
    const prefix = uint();
    return prefix < 253 ? prefix : uint(2 ** (prefix - 252));
  }

  function push() {
    const op = uint();
    if (op > 0x4e) throw new Error('Expected LBRY push data');
    return take(op < 0x4c ? op : uint(2 ** (op - 0x4c)));
  }

  return { take, uint, count, push, remaining: () => bytes.subarray(offset) };
}

const OP_CLAIM_NAME = 0xb5;
const OP_SUPPORT_CLAIM = 0xb6;
const OP_UPDATE_CLAIM = 0xb7;
const OP_2DROP = 0x6d;
const OP_DROP = 0x75;

export type LbryOutput = {
  nout: number;
  amount: bigint;
  script: Uint8Array;
  op?: 'create' | 'update' | 'support';
  name?: Uint8Array;
  claimId?: string;
  claim?: Uint8Array;
  data?: Uint8Array;
  payment?: Uint8Array;
};

export type LbryTransaction = {
  raw: Uint8Array;
  txid: string;
  id: string;
  version: number;
  inputs: Array<{ outpoint: Uint8Array; script: Uint8Array; sequence: number }>;
  outputs: Array<LbryOutput>;
  lockTime: number;
};

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

// A create's claim ID is the HASH160 of its outpoint in wire order: the
// transaction hash, then the output index as 32 big-endian bits.
async function createdClaimId(hash: Uint8Array, nout: number): Promise<string> {
  const point = new Uint8Array(36);
  point.set(hash);
  new DataView(point.buffer).setUint32(32, nout);
  const digest = ripemd160(Hex.parse(bytesToHex(await sha256(point)))).toString();
  return bytesToHex(hexToBytes(digest).reverse());
}

// Claim names, updates and supports prefix the payment script. A script
// that does not parse as one is an ordinary output, as on the node.
async function claimScript(output: LbryOutput, hash: Uint8Array): Promise<LbryOutput> {
  try {
    const script = reader(output.script);
    const op = script.uint();
    if (op !== OP_CLAIM_NAME && op !== OP_SUPPORT_CLAIM && op !== OP_UPDATE_CLAIM) return output;
    const name = script.push();
    const target = op === OP_CLAIM_NAME ? undefined : script.push();
    if (target && target.length !== 20) return output;
    // A support may omit its data: <name> <claim hash> OP_2DROP OP_DROP.
    const value = op === OP_SUPPORT_CLAIM && script.remaining()[0] === OP_2DROP ? undefined : script.push();
    const last = value && op !== OP_CLAIM_NAME ? OP_2DROP : OP_DROP;
    if (script.uint() !== OP_2DROP || script.uint() !== last) return output;
    if (op !== OP_SUPPORT_CLAIM && !value.length) return output;
    const claimId = target ? bytesToHex(target.slice().reverse()) : await createdClaimId(hash, output.nout);
    const fields = { name, claimId, payment: script.remaining() };
    if (op === OP_SUPPORT_CLAIM) return { ...output, ...fields, op: 'support', ...(value && { data: value }) };
    return { ...output, ...fields, op: target ? 'update' : 'create', claim: value };
  } catch {
    return output;
  }
}

export async function parseTransaction(raw: Uint8Array): Promise<LbryTransaction> {
  const tx = reader(raw);
  const version = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getInt32(0, true);
  tx.take(4);
  const inputs = [];
  for (let count = tx.count(); count > 0; count--) {
    const outpoint = tx.take(36);
    const script = tx.take(tx.count());
    inputs.push({ outpoint, script, sequence: tx.uint(4) });
  }
  const hash = await sha256(await sha256(raw));
  const outputs = [];
  for (let nout = 0, count = tx.count(); nout < count; nout++) {
    const amount = new DataView(tx.take(8).slice().buffer).getBigUint64(0, true);
    outputs.push(await claimScript({ nout, amount, script: tx.take(tx.count()) }, hash));
  }
  const lockTime = tx.uint(4);
  if (tx.remaining().length) throw new Error('Trailing LBRY transaction bytes');
  const txid = bytesToHex(hash.slice().reverse());
  return { raw, txid, id: txIdFromTxid(txid), version, inputs, outputs, lockTime };
}

// The unit's ID names its bytes: the double SHA-256 of the raw transaction.
export async function verifiedTransaction(id: string, raw: Uint8Array | null): Promise<LbryTransaction> {
  if (!raw?.length) throw new Error('Missing LBRY transaction');
  const tx = await parseTransaction(raw);
  if (tx.id !== id) throw new Error('Wrong LBRY transaction');
  return tx;
}
