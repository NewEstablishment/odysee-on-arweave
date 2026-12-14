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

export function claimOutput(transaction: Uint8Array, nout: number) {
  const tx = reader(transaction);
  tx.take(4); // version
  let firstInput: Uint8Array | undefined;
  for (let inputs = tx.count(); inputs > 0; inputs--) {
    const outpoint = tx.take(36);
    firstInput ??= outpoint;
    tx.take(tx.count());
    tx.take(4); // sequence
  }
  const outputs = tx.count();
  if (!Number.isInteger(nout) || nout < 0 || nout >= outputs) throw new Error('Missing LBRY output');
  let script: Uint8Array;
  for (let i = 0; i <= nout; i++) {
    tx.take(8); // amount
    script = tx.take(tx.count());
  }
  const output = reader(script);
  const op = output.uint();
  if (op !== 0xb5 && op !== 0xb7) throw new Error('Expected a claim or update');
  const name = output.push();
  const update = op === 0xb7 ? output.push() : undefined;
  if (update && update.length !== 20) throw new Error('Invalid update claim ID');
  const claim = output.push();
  if (output.uint() !== 0x6d || output.uint() !== (op === 0xb5 ? 0x75 : 0x6d)) {
    throw new Error('Invalid LBRY claim script');
  }
  return { claim, name, update, payment: output.remaining(), firstInput };
}

export function repostTargetId(record: Record<string, any>): string | undefined {
  if (typeof record.claim !== 'string') return;
  const transaction = base64UrlToBytes(record['raw-transaction']);
  if (!transaction) return;
  const { claim } = claimOutput(transaction, record.nout);
  // Without a claim envelope, field 4 is a certificate.
  if (claim[0] !== 0 && claim[0] !== 1) return;
  // Claim.repost (4) -> ClaimReference.claim_hash (1), in wire byte order.
  const repost = protoLengthField(claimEnvelope(claim).message, 4);
  if (!repost) return;
  const hash = protoLengthField(repost, 1);
  if (hash?.length !== 20) throw new Error('Invalid repost target');
  return bytesToHex(hash.reverse());
}

export async function transactionId(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await crypto.subtle.digest('SHA-256', raw));
  return bytesToHex(new Uint8Array(hash).reverse());
}

export async function verifiedStreamSource(outpoint: string, record: Record<string, unknown>) {
  const raw = base64UrlToBytes(record['raw-transaction']);
  const { txid, nout } = record;
  if (!raw || typeof txid !== 'string' || typeof nout !== 'number' || outpoint !== `${txid}:${nout}`) {
    throw new Error('Wrong LBRY outpoint');
  }
  if ((await transactionId(raw)) !== txid) throw new Error('Wrong LBRY transaction');

  // V1 has no envelope byte. Claim.stream -> Stream.source -> descriptor
  // is 3 -> 3 -> 3 in v1 and 1 -> 1 -> 6 in v2.
  const { claim } = claimOutput(raw, nout);
  const v1 = claim[0] === 8 && claim[1] === 1 && claim[2] === 16 && claim[3] === 1;
  const stream = protoLengthField(claimEnvelope(claim).message, v1 ? 3 : 1);
  const source = stream && protoLengthField(stream, v1 ? 3 : 1);
  const sd = source && protoLengthField(source, v1 ? 3 : 6);
  if (sd?.length !== 48 || bytesToHex(sd) !== record['sd-hash']) throw new Error('Wrong LBRY descriptor hash');
  const mediaType = new TextDecoder().decode(protoLengthField(source, 4));
  return { sdHash: bytesToHex(sd), mediaType };
}
