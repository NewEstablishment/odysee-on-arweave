import { Buffer as NodeBuffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
import {
  base64UrlToBytes,
  hexToBytes,
  parseTransaction,
  txIdFromTxid,
  txidFromTxId,
  verifiedTransaction,
} from './lbryClaim';
import { decodeClaim, signedBy } from './lbryV1';

// Real transactions: page fixtures exported from the chain, and the ones
// in the node's own tests (`lib_lbry_tx`, `lib_lbry_ancestry`).
function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../tests/fixtures/lbry/${name}.json`, import.meta.url), 'utf8'));
}

const node = fixture('node-transactions');
const signed = ['audio', 'collection', 'current', 'embedded', 'emoji', 'mixed', 'output1', 'repost', 'type1'];
const streams = [...signed.filter((name) => !['collection', 'repost'].includes(name)), 'current-unsigned', 'unsigned'];

function raw(output: Record<string, any>) {
  return base64UrlToBytes(output['raw-transaction']);
}

async function claim(output: Record<string, any>, bytes = raw(output)) {
  return decodeClaim(await parseTransaction(bytes), output.nout);
}

describe('LBRY transactions', () => {
  it.each([...streams, 'collection', 'repost'])('names %s by its display-order transaction ID', async (name) => {
    const output = fixture(name);
    const tx = await verifiedTransaction(txIdFromTxid(output.txid), raw(output));
    expect(tx.txid).toBe(output.txid);
    expect(txidFromTxId(tx.id)).toBe(output.txid);
    expect(tx.outputs[output.nout].claimId).toBe(output['claim-id']);
  });

  it('refuses bytes returned for another ID or changed in transit', async () => {
    const output = fixture('current');
    const other = txIdFromTxid(fixture('mixed').txid);
    await expect(verifiedTransaction(other, raw(output))).rejects.toThrow('Wrong LBRY transaction');
    const changed = raw(output);
    changed[changed.length - 5] ^= 1;
    await expect(verifiedTransaction(txIdFromTxid(output.txid), changed)).rejects.toThrow('Wrong LBRY transaction');
    await expect(verifiedTransaction(txIdFromTxid(output.txid), null)).rejects.toThrow('Missing');
  });

  it('refuses trailing and truncated bytes', async () => {
    const bytes = hexToBytes(node.stream);
    await expect(parseTransaction(new Uint8Array([...bytes, 0]))).rejects.toThrow('Trailing');
    await expect(parseTransaction(bytes.subarray(0, bytes.length - 1))).rejects.toThrow('Truncated');
  });

  it('derives a created claim ID and reads an updated one from its script', async () => {
    const stream = await parseTransaction(hexToBytes(node.stream));
    expect(stream.txid).toBe('51d3cd6a27420addb648347410233931b862ab52660c1dba58806b5b0f38a460');
    expect(stream.outputs.map(({ op, claimId, amount }) => [op, claimId, amount])).toEqual([
      ['create', '9cc7f0e3de8db3b2ffd6dc0b4f1a0f0ca48a6b49', 100000n],
      [undefined, undefined, 344174550n],
    ]);
    const channel = await parseTransaction(hexToBytes(node['previous-channel']));
    expect(channel.txid).toBe('fd8f4b898288c6e42f0652dd05d0829200cda1d9526d950104ddc8ba187a8fad');
    expect(channel.outputs[0]).toMatchObject({ op: 'update', claimId: '585d54c7b82fd92043ed583c5aea18a9547028aa' });
    const update = fixture('unsigned');
    expect(await claim(update)).toMatchObject({ 'claim-op': 'update', 'claim-id': update['claim-id'] });
  });

  it('refuses a payment output as a claim', async () => {
    const tx = await parseTransaction(hexToBytes(node.stream));
    await expect(decodeClaim(tx, 1)).rejects.toThrow('Expected a claim');
    await expect(decodeClaim(tx, 2)).rejects.toThrow('Expected a claim');
  });
});

describe('LBRY claims', () => {
  it.each(streams)('reads %s only from the transaction bytes', async (name) => {
    const output = fixture(name);
    const checked = await claim(output);
    expect(checked).toMatchObject({
      kind: 'stream',
      'claim-name': output['claim-name'],
      'claim-op': output['claim-op'],
      'sd-hash': output['sd-hash'],
    });
    // The audio fixture's projection dropped the signed duration.
    const audio = name === 'audio' && { audio: { duration: 20870 } };
    expect(checked.value).toEqual({ ...output.value, ...audio });
  });

  it('reads a repost target and a collection list', async () => {
    expect(await claim(fixture('repost'))).toMatchObject({
      kind: 'repost',
      'repost-target': '78800e9e84b359438cf5117f5d6998ea2f18d333',
    });
    expect((await claim(fixture('collection'))).value).toMatchObject({
      title: 'RACBR (backing track)',
      claims: ['47270c497c281c02289831d6fb7836d39ca433ca', '25af78f9a73ebb57fcd71aa89b1e2476149015bd'],
    });
  });

  it.each(['output1', 'current'])('reads the %s channel and its own key', async (name) => {
    const channel = fixture(name)['channel-evidence'];
    expect(await claim(channel)).toMatchObject({
      kind: 'channel',
      'claim-id': channel['claim-id'],
      'claim-name': channel['claim-name'],
      'public-key': channel['public-key'],
    });
  });

  it('reads current channel metadata', async () => {
    const { value } = await claim(fixture('current')['channel-evidence']);
    expect(value.title).toBe('Veritasium');
    expect(value.cover.url).toBe('https://thumbnails.lbry.com/banner-UCHnyfMqiRRG1u-2MsSQLbXA');
  });

  it('refuses a certificate for a different curve', async () => {
    const channel = fixture('current')['channel-evidence'];
    const bytes = NodeBuffer.from(raw(channel));
    const curve = bytes.indexOf(NodeBuffer.from('06052b8104000a', 'hex'));
    expect(curve).toBeGreaterThan(0);
    bytes[curve + 6] ^= 1;
    await expect(claim(channel, new Uint8Array(bytes))).rejects.toThrow('secp256k1');
  });
});

describe('LBRY channel signatures', () => {
  it.each(signed)('verifies %s under its channel key', async (name) => {
    const output = fixture(name);
    const stream = await claim(output);
    expect(stream.signed.channelId).toBe(output['channel-evidence']['claim-id']);
    expect(signedBy(stream, await claim(output['channel-evidence']))).toBe(true);
  });

  it("verifies the node's stream under its channel's current transaction", async () => {
    const stream = await decodeClaim(await parseTransaction(hexToBytes(node.stream)), 0);
    const channel = await decodeClaim(await parseTransaction(hexToBytes(node.channel)), 0);
    expect(channel['claim-name']).toBe('@SEMINERIOSalvatore');
    expect(signedBy(stream, channel)).toBe(true);
  });

  it('refuses another channel, even under the signed channel ID', async () => {
    const stream = await claim(fixture('current'));
    const other = await claim(fixture('mixed')['channel-evidence']);
    expect(signedBy(stream, other)).toBe(false);
    expect(signedBy(stream, { ...other, 'claim-id': stream.signed.channelId })).toBe(false);
    expect(signedBy(stream, { ...stream, 'claim-id': stream.signed.channelId })).toBe(false);
  });

  it.each(['current', 'mixed'])('refuses a %s stream with another first input', async (name) => {
    const output = fixture(name);
    const bytes = raw(output);
    bytes[5] ^= 1;
    const stream = await claim(output, bytes);
    expect(signedBy(stream, await claim(output['channel-evidence']))).toBe(false);
  });

  it('refuses a v1 stream paid to another address', async () => {
    const output = fixture('output1');
    const bytes = NodeBuffer.from(raw(output));
    const value = NodeBuffer.from(output.claim, 'base64url');
    const payment = bytes.indexOf(value) + value.length + 2;
    expect(bytes.subarray(payment, payment + 3).toString('hex')).toBe('76a914');
    bytes[payment + 3] ^= 1;
    const stream = await claim(output, new Uint8Array(bytes));
    expect(signedBy(stream, await claim(output['channel-evidence']))).toBe(false);
  });

  it('never attributes an unsigned stream', async () => {
    const stream = await claim(fixture('current-unsigned'));
    expect(stream.signed).toBeUndefined();
    expect(signedBy(stream, await claim(fixture('current')['channel-evidence']))).toBe(false);
  });
});
