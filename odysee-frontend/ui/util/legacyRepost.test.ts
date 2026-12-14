import { Buffer as NodeBuffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from '@voidzero-dev/vite-plus-test';
import { base64UrlToBytes, repostTargetId, transactionId } from './lbryClaim';
import { lbryOutpointCommitmentId } from './lbryCommitment';

function record(claim: number[], id = 'a'.repeat(40)) {
  const hash = NodeBuffer.from(id, 'hex').reverse();
  const script = [0xb7, 1, 97, 20, ...hash, claim.length, ...claim, 0x6d, 0x6d];
  const tx = NodeBuffer.from([1, 0, 0, 0, 0, 1, ...Array(8).fill(0), script.length, ...script, 0, 0, 0, 0]);
  return { claim: NodeBuffer.from(claim).toString('base64url'), 'raw-transaction': tx.toString('base64url'), nout: 0 };
}

describe('legacy repost references', () => {
  it.each([
    ['old channel', [8, 1, 16, 2, 34, 7, 8, 1, 16, 3, 34, 1, 7]],
    ['old video', [8, 1, 16, 1, 26, 2, 8, 1]],
    ['new channel', [0, 18, 3, 10, 1, 2]],
  ] as const)('ignores the %s', (_, claim) => {
    expect(repostTargetId(record([...claim]))).toBeUndefined();
  });

  it('reads a new repost in wire byte order', () => {
    const claim = [0, 34, 22, 10, 20, ...Array(20).keys()];
    expect(repostTargetId(record(claim))).toBe('131211100f0e0d0c0b0a09080706050403020100');
  });

  it.each([[[]], [[10, 1, 7]]])('refuses a new repost with an invalid reference %j', (reference) => {
    expect(() => repostTargetId(record([0, 34, reference.length, ...reference]))).toThrow('Invalid repost target');
  });
});

describe('legacy repost resolution', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function output(claim: number[], id: string, fields = {}) {
    const bytes = record(claim, id);
    const txid = await transactionId(base64UrlToBytes(bytes['raw-transaction']));
    return { ...bytes, txid, 'claim-id': id, 'claim-name': 'a', 'claim-op': 'update', ...fields };
  }

  it.each(['direct', 'wrapped', 'value-type'])('stops at a second repost (%s)', async (kind) => {
    const root = await output([0, 34, 22, 10, 20, ...Array(20).fill(0xbb)], 'a'.repeat(40));
    const nested = await output([0, 34, 22, 10, 20, ...Array(20).fill(0xcc)], 'b'.repeat(40));
    const fields = kind === 'wrapped' ? { data: nested } : { 'value-type': 'repost' };
    const target = kind === 'direct' ? nested : await output([0, 10, 0], nested['claim-id'], fields);
    const records = [root, { ...target, 'sd-hash': 'd'.repeat(96) }];
    const ids = await Promise.all(records.map(({ txid }) => lbryOutpointCommitmentId(txid, 0)));
    vi.stubGlobal('window', { location: new URL('http://127.0.0.1:19524') });
    const read = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      if (url.endsWith('/verify-outpoint')) return Response.json({ body: true });
      if (params.has('outpoint-id')) {
        const output = records[ids.indexOf(params.get('outpoint-id'))];
        const proof = {
          'commitment-device': 'lbry@1.0',
          'native-id-type': 'outpoint',
          'native-id': output.txid + '00000000',
          evidence: 'claim',
          committed: Object.keys(output),
        };
        return Response.json({ output, proof });
      }
      const key = params.get('read');
      if (key === 'odysee/stream-id/' + root.txid + ':0') return Response.json(root);
      if (key === 'odysee/claim-id/' + nested['claim-id']) return Response.json(target);
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', read);
    const { fetchHyperbeamResolve } = await import('./hyperbeam');
    const uri = `lbry://out_${root.txid}_0`;
    expect((await fetchHyperbeamResolve({ uri }))[uri].error?.code).toBe('NOT_FOUND');
    expect(read).toHaveBeenCalledTimes(6);
  });
});
