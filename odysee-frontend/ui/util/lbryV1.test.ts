import { Buffer as NodeBuffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
import { transactionId } from './lbryClaim';
import { lbryOutpointCommitmentId, verifyLbryOutpoint } from './lbryCommitment';

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../tests/fixtures/lbry/${name}.json`, import.meta.url), 'utf8'));
}

// The stand-in accepts every replay, including changes to the committed field list.
async function verify(output: Record<string, any>, evidence = 'claim') {
  const { txid, nout } = output;
  const id = await lbryOutpointCommitmentId(txid, nout);
  const proof = {
    'commitment-device': 'lbry@1.0',
    'native-id-type': 'outpoint',
    'native-id': txid + nout.toString(16).padStart(8, '0'),
    evidence,
    committed: Object.keys(output),
  };
  return verifyLbryOutpoint({ ...output, commitments: { [id]: proof } }, id, async () => true);
}

describe('v1 LBRY outputs', () => {
  it.each(['output1', 'type1', 'unsigned'])('reads %s metadata only from the transaction', async (name) => {
    const output = fixture(name);
    const value = { title: 'Changed', tags: ['changed'] };
    const verified = await verify({ ...output, value, timestamp: 123, data: { title: 'Changed' } });
    expect(verified?.value).toEqual(output.value);
    expect(verified?.timestamp).toBeUndefined();
    expect(verified?.data).toBeUndefined();
  });

  it('derives a certificate from its own output without a projected title', async () => {
    const channel = fixture('output1')['channel-evidence'];
    const result = await verify({ ...channel, value: { title: 'Changed' } }, 'channel');
    expect(result?.['claim-name']).toBe(channel['claim-name']);
    expect(result?.value).toBeUndefined();
    expect(await verify({ ...channel, 'claim-name': '@changed' }, 'channel')).toBeNull();
  });

  it('requires the original channel evidence and publisher ID for a signed stream', async () => {
    const output = fixture('output1');
    const other = fixture('type1')['channel-evidence'];
    expect(await verify({ ...output, 'channel-evidence': other })).toBeNull();
    delete output['channel-evidence'];
    expect(await verify(output)).toBeNull();
    delete output['signing-channel-id'];
    expect(await verify(output)).toBeNull();
  });

  it('does not attribute an unsigned stream or accept a substituted name, ID or descriptor', async () => {
    const output = fixture('unsigned');
    const other = fixture('output1');
    for (const key of ['channel-evidence', 'claim-id', 'claim-name', 'sd-hash', 'claim']) {
      expect(await verify({ ...output, [key]: other[key] })).toBeNull();
    }
  });

  it('rejects a different payment address even with matching transaction and claim IDs', async () => {
    const output = fixture('output1');
    const raw = NodeBuffer.from(output['raw-transaction'], 'base64url');
    const claim = NodeBuffer.from(output.claim, 'base64url');
    const payment = raw.indexOf(claim) + claim.length + 2;
    expect(raw.subarray(payment, payment + 3).toString('hex')).toBe('76a914');
    raw[payment + 3] ^= 1;
    output['raw-transaction'] = raw.toString('base64url');
    output.txid = await transactionId(new Uint8Array(raw));
    const point = NodeBuffer.concat([NodeBuffer.from(output.txid, 'hex').reverse(), NodeBuffer.from([0, 0, 0, 1])]);
    const digest = createHash('sha256').update(point).digest();
    output['claim-id'] = createHash('ripemd160').update(digest).digest().reverse().toString('hex');
    expect(await verify(output)).toBeNull();
  });
});

describe('current streams signed by a v1 channel', () => {
  it('checks the original stream and certificate even if the projection changes', async () => {
    const output = fixture('mixed');
    const checked = await verify({ ...output, value: { title: 'Changed' } });
    expect(checked?.value).toEqual(output.value);
    const channel = output['channel-evidence'];
    expect(checked?.['channel-evidence']['claim-name']).toBe(channel['claim-name']);
    channel['claim-name'] = '@changed';
    expect(await verify(output)).toBeNull();
  });

  it('keeps a detached stream unattributed and refuses a stripped publisher', async () => {
    const output = fixture('mixed');
    delete output['channel-evidence'];
    const checked = await verify({ ...output, value: { title: 'Changed' } });
    expect(checked?.value).toEqual(output.value);
    expect(checked?.['channel-evidence']).toBeUndefined();
    delete output['signing-channel-id'];
    expect(await verify(output)).toBeNull();
  });

  it('refuses a different first input', async () => {
    const output = fixture('mixed');
    const raw = NodeBuffer.from(output['raw-transaction'], 'base64url');
    raw[5] ^= 1;
    output['raw-transaction'] = raw.toString('base64url');
    output.txid = await transactionId(new Uint8Array(raw));
    const point = NodeBuffer.concat([NodeBuffer.from(output.txid, 'hex').reverse(), NodeBuffer.alloc(4)]);
    const digest = createHash('sha256').update(point).digest();
    output['claim-id'] = createHash('ripemd160').update(digest).digest().reverse().toString('hex');
    expect(await verify(output)).toBeNull();
  });
});

describe('current LBRY streams', () => {
  it('reads the signed audio duration without a homepage hint', async () => {
    expect((await verify(fixture('audio')))?.value.audio.duration).toBe(20870);
  });

  it.each(['current', 'current-unsigned'])('derives %s fields from the selected output', async (name) => {
    const output = fixture(name);
    const value = { title: 'Changed', description: 'Changed', thumbnail: { url: 'changed' } };
    const checked = await verify({ ...output, value, timestamp: 123, meta: { claims_in_channel: 20 } });
    expect(checked?.value).toEqual(output.value);
    expect(checked?.timestamp).toBeUndefined();
    expect(checked?.meta).toBeUndefined();
    expect(await verify({ ...output, 'claim-name': 'another' })).toBeNull();
    expect(await verify({ ...output, 'sd-hash': '0'.repeat(96) })).toBeNull();
  });

  it('rejects a bad signature under a matching current certificate and new transaction ID', async () => {
    const output = fixture('current');
    const raw = NodeBuffer.from(output['raw-transaction'], 'base64url');
    raw[5] ^= 1;
    output['raw-transaction'] = raw.toString('base64url');
    output.txid = await transactionId(new Uint8Array(raw));
    const point = NodeBuffer.concat([NodeBuffer.from(output.txid, 'hex').reverse(), NodeBuffer.alloc(4)]);
    const digest = createHash('sha256').update(point).digest();
    output['claim-id'] = createHash('ripemd160').update(digest).digest().reverse().toString('hex');
    expect(await verify(output)).toBeNull();
  });

  it('never attributes an unsigned current stream', async () => {
    const output = fixture('current-unsigned');
    const channel = fixture('current')['channel-evidence'];
    expect(await verify({ ...output, 'channel-evidence': channel })).toBeNull();
    expect((await verify({ ...output, signing_channel: channel }))?.signing_channel).toBeUndefined();
  });
});

describe('current LBRY channels and references', () => {
  it('rejects a certificate for a different curve even with the same point and a matching transaction ID', async () => {
    const channel = fixture('current')['channel-evidence'];
    const raw = NodeBuffer.from(channel['raw-transaction'], 'base64url');
    const claim = NodeBuffer.from(channel.claim, 'base64url');
    const offset = raw.indexOf(claim);
    const curve = claim.indexOf(NodeBuffer.from('06052b8104000a', 'hex'));
    expect(curve).toBeGreaterThan(0);
    claim[curve + 6] ^= 1;
    raw.set(claim, offset);
    channel.claim = claim.toString('base64url');
    channel['raw-transaction'] = raw.toString('base64url');
    channel.txid = await transactionId(new Uint8Array(raw));
    expect(await verify(channel, 'channel')).toBeNull();
  });

  it('keeps only the transaction-backed channel fields', async () => {
    const channel = fixture('current')['channel-evidence'];
    const value = { title: 'Changed', description: 'Changed', thumbnail: { url: 'changed' } };
    const checked = await verify({ ...channel, value, meta: { claims_in_channel: 42 } }, 'channel');
    expect(checked?.claim).toBe(channel.claim);
    expect(checked?.value).toBeUndefined();
    expect(checked?.meta).toBeUndefined();
    expect(await verify({ ...channel, 'claim-name': '@changed' }, 'channel')).toBeNull();
    expect(await verify({ ...channel, 'public-key': '00' }, 'channel')).toBeNull();
    expect(await verify(channel, 'claim')).toBeNull();
  });

  it.each(['repost', 'collection'])('checks the %s publisher and discards injected fields', async (name) => {
    const output = fixture(name);
    const value = { title: 'Changed', description: 'Changed', thumbnail: { url: 'changed' } };
    const checked = await verify({ ...output, value, reposted_claim: value });
    expect(checked?.['signing-channel-id']).toBe(output['channel-evidence']['claim-id']);
    expect(checked?.value?.title).toBe(name === 'collection' ? 'RACBR (backing track)' : undefined);
    expect(checked?.value?.description).not.toBe('Changed');
    expect(checked?.value?.thumbnail?.url).not.toBe('changed');
    expect(checked?.reposted_claim).toBeUndefined();
    expect(await verify({ ...output, 'channel-evidence': fixture('current')['channel-evidence'] })).toBeNull();
  });
});
