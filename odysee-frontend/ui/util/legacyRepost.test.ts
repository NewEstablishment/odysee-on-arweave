import { Buffer as NodeBuffer } from 'node:buffer';
import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
import { repostTargetId } from './lbryClaim';

function record(claim: number[]) {
  const script = [0xb5, 1, 97, claim.length, ...claim, 0x6d, 0x75];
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
