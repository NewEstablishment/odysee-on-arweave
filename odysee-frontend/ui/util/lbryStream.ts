import { bytesToHex, hexToBytes, verifiedStreamSource } from './lbryClaim';
import { readBlob, readDescriptor, readStreamRecord } from './lbryReads';

const BLOB_SIZE = 2 ** 21;
const STRIDE = BLOB_SIZE - 1; // one byte of PKCS#7 padding except on the final blob

type BlobEntry = { blob_hash: string; blob_num: number; length: number; iv: string };

async function checkHash(bytes: ArrayBuffer, hash: string) {
  const digest = await crypto.subtle.digest('SHA-384', bytes);
  if (bytesToHex(new Uint8Array(digest)) !== hash) throw new Error('LBRY hash mismatch');
}

export async function openStream(node: string, outpoint: string) {
  const response = await readStreamRecord(node, outpoint);
  if (response.status !== 200) throw new Error(`Stream read failed (HTTP ${response.status})`);
  const { sdHash, mediaType } = await verifiedStreamSource(outpoint, await response.json());
  const raw = await readDescriptor(node, sdHash);
  await checkHash(raw, sdHash);
  const descriptor = JSON.parse(new TextDecoder().decode(raw));
  const blobs: BlobEntry[] = descriptor.blobs;
  const keyBytes = hexToBytes(descriptor.key);
  if (keyBytes?.length !== 16 || !Array.isArray(blobs) || blobs.length < 2) throw new Error('Invalid descriptor');
  const end = blobs.pop();
  if (end.length !== 0 || end.blob_num !== blobs.length || 'blob_hash' in end) throw new Error('Invalid terminator');
  const lastIndex = blobs.length - 1;
  for (const [index, blob] of blobs.entries()) {
    const validSize =
      index === lastIndex
        ? Number.isInteger(blob.length) && blob.length > 0 && blob.length <= BLOB_SIZE && blob.length % 16 === 0
        : blob.length === BLOB_SIZE;
    if (
      blob.blob_num !== index ||
      !validSize ||
      !/^[a-f0-9]{96}$/.test(blob.blob_hash) ||
      !/^[a-f0-9]{32}$/.test(blob.iv)
    ) {
      throw new Error('Invalid blob entry');
    }
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['decrypt']);
  async function decrypt(index: number, signal?: AbortSignal) {
    const blob = blobs[index];
    const bytes = await readBlob(node, blob.blob_hash, signal);
    if (bytes.byteLength !== blob.length) throw new Error('Wrong blob length');
    await checkHash(bytes, blob.blob_hash);
    const params = { name: 'AES-CBC', iv: hexToBytes(blob.iv) };
    const plain = new Uint8Array(await crypto.subtle.decrypt(params, key, bytes));
    if (index !== lastIndex && plain.length !== STRIDE) throw new Error('Wrong plaintext length');
    return plain;
  }

  // Only the checked tail reveals the exact plaintext length.
  const last = await decrypt(lastIndex);
  return {
    size: lastIndex * STRIDE + last.length,
    mediaType,
    async slice(position: number, end: number, signal: AbortSignal) {
      const index = Math.floor(position / STRIDE);
      const bytes = index === lastIndex ? last : await decrypt(index, signal);
      return bytes.subarray(position % STRIDE, end - index * STRIDE);
    },
  };
}

// End is exclusive, as for Uint8Array.subarray.
export function byteRange(range: string | null, size: number) {
  if (range === null) return { start: 0, end: size };
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size;
  return start < end ? { start, end } : null;
}
