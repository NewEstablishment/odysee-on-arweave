import { hyperbeamReadUrl } from './hyperbeamRead.ts';
import { bytesToBase64Url, bytesToHex, hexToBytes, parseTransaction, verifiedTransaction } from './lbryClaim.ts';
import { decodeClaim, signedBy, type LbryClaim } from './lbryV1.ts';

// Legacy units are read by ID like any other data, and checked here from
// their bytes: a transaction by its TxID (its double SHA-256), a descriptor
// or blob by the SHA-384 its reader already knows. The node's own decoding of
// a unit is never used. The web server imports this module too, so it keeps
// to the TypeScript that Node strips: no parameter properties.
export class LbryReadError extends Error {
  readonly status: number;
  readonly body: Uint8Array;

  constructor(status: number, body: Uint8Array) {
    super(`LBRY read failed (HTTP ${status})`);
    this.status = status;
    this.body = body;
  }
}

// Always a whole object. Never send credentials or follow a redirect.
async function readUnit(node: string, key: string, field: string, signal?: AbortSignal) {
  const response = await fetch(hyperbeamReadUrl(node, key, field), {
    credentials: 'omit',
    redirect: 'error',
    signal: signal || AbortSignal.timeout(15000),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (response.status === 404) return null;
  if (!response.ok) throw new LbryReadError(response.status, bytes);
  return bytes;
}

async function sha(algorithm: string, bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest(algorithm, bytes as Uint8Array<ArrayBuffer>));
}

export async function readTransaction(node: string, id: string, signal?: AbortSignal) {
  const raw = await readUnit(node, id, 'raw', signal);
  return raw && verifiedTransaction(id, raw);
}

// Every create and update in the transaction that decodes as a claim.
export async function transactionClaims(tx: Awaited<ReturnType<typeof parseTransaction>>) {
  const claims = await Promise.all(
    tx.outputs.map((output) => (output.claim ? decodeClaim(tx, output.nout).catch(() => null) : null))
  );
  return claims.filter(Boolean);
}

// The claim table links a claim ID to the transaction of its current output.
// The bytes name their own TxID; the claim must be one of its outputs.
function claimTableRead(node: string, claimId: string) {
  return readUnit(node, `~lbry@1.0/claims/${claimId}`, 'raw');
}

async function tableClaim(raw: Uint8Array, claimId: string) {
  const tx = await parseTransaction(raw);
  const output = tx.outputs.find((candidate) => candidate.claim && candidate.claimId === claimId);
  if (!output) throw new Error('Wrong LBRY claim');
  return decodeClaim(tx, output.nout);
}

export async function readClaim(node: string, claimId: string): Promise<LbryClaim | null> {
  const raw = await claimTableRead(node, claimId);
  return raw && tableClaim(raw, claimId);
}

// A signed claim belongs to a channel only if the key in the channel's own
// transaction verifies its signature. A channel unit that fails its checks
// names no channel; a failed read is an error.
export async function readSigningChannel(node: string, claim: LbryClaim): Promise<LbryClaim | null> {
  if (!claim.signed) return null;
  const raw = await claimTableRead(node, claim.signed.channelId);
  const channel = raw && (await tableClaim(raw, claim.signed.channelId).catch(() => null));
  return channel && signedBy(claim, channel) ? channel : null;
}

// Descriptors and blobs are named by the SHA-384 their reader holds. Their
// ID is the SHA-256 of that hash.
export async function readHashed(node: string, hash: string, field: string, signal?: AbortSignal) {
  const id = bytesToBase64Url(await sha('SHA-256', hexToBytes(hash)));
  const bytes = await readUnit(node, id, field, signal);
  if (!bytes) throw new Error('Missing LBRY data');
  if (bytesToHex(await sha('SHA-384', bytes)) !== hash) throw new Error('LBRY hash mismatch');
  return bytes;
}
