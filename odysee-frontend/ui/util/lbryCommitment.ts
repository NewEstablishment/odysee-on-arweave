import { base64UrlToBytes, transactionId } from './lbryClaim.ts';
import { verifyClaimOutput } from './lbryV1.ts';

export const committedOutput = Symbol('committedOutput');

export function hasLbryOutpointCommitment(payload: any, immutableId: string): boolean {
  const commitments = payload?.commitments;
  if (!commitments || typeof commitments !== 'object' || Array.isArray(commitments)) return false;

  const commitment = commitments[immutableId];
  return (
    commitment?.['commitment-device'] === 'lbry@1.0' &&
    commitment?.['native-id-type'] === 'outpoint' &&
    typeof commitment?.['native-id'] === 'string'
  );
}

export function lbryEvidenceCommitmentId(payload: any, evidence: 'claim' | 'channel'): string | null {
  const commitments = payload?.commitments;
  if (!commitments || typeof commitments !== 'object' || Array.isArray(commitments)) return null;

  for (const [id, commitment] of Object.entries(commitments)) {
    const fields = commitment as Record<string, any>;
    if (
      /^[0-9A-Za-z_-]{41,128}$/.test(id) &&
      commitment &&
      typeof commitment === 'object' &&
      !Array.isArray(commitment) &&
      fields['commitment-device'] === 'lbry@1.0' &&
      fields['native-id-type'] === 'outpoint' &&
      fields.evidence === evidence
    ) {
      return id;
    }
  }

  return null;
}

// The ID of the `lbry@1.0` outpoint commitment on a claim output, as the
// device derives it: the SHA-256 of the txid bytes followed by the output
// index as 32 big-endian bits. Device replies omit unsigned proofs.
export async function lbryOutpointCommitmentId(txid: string, nout: number): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/i.test(txid) || !Number.isInteger(nout) || nout < 0 || nout > 0xffffffff) return null;
  const bytes = new Uint8Array(36);
  for (let index = 0; index < 32; index += 1) bytes[index] = Number.parseInt(txid.slice(index * 2, index * 2 + 2), 16);
  new DataView(bytes.buffer).setUint32(32, nout);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// Bind the raw transaction to the selected output locally. Ask the codec
// to replay exactly the fields the page will consume. Discard HTTP headers
// and uncommitted extensions.
export async function verifyLbryOutpoint(
  payload: Record<string, any>,
  id: string,
  replay: (request: Record<string, any>) => Promise<boolean>
): Promise<Record<string, any> | null> {
  if (!hasLbryOutpointCommitment(payload, id)) return null;
  const proof = payload.commitments[id];
  if (proof.evidence !== 'claim' && proof.evidence !== 'channel') return null;
  if (!Array.isArray(proof.committed) || !proof.committed.every((key: string) => Object.hasOwn(payload, key)))
    return null;
  const output = Object.fromEntries(proof.committed.map((key: string) => [key, payload[key]]));
  const { txid, nout } = output;
  if ((await lbryOutpointCommitmentId(txid, nout)) !== id) return null;
  if (proof['native-id'] !== txid + nout.toString(16).padStart(8, '0')) return null;

  const raw = base64UrlToBytes(output['raw-transaction']);
  if (!raw || (await transactionId(raw)) !== txid || !(await replay({ 'outpoint-id': id, output, proof }))) return null;
  try {
    const checked = await verifyClaimOutput(output, raw, proof.evidence);
    return { ...checked, [committedOutput]: output, commitments: { [id]: proof } };
  } catch {
    return null;
  }
}
