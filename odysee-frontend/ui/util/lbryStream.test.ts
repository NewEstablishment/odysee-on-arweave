import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
import { verifiedStreamSource } from './lbryClaim';
import { byteRange } from './lbryStream';

// An actual stream output. The record supplies no trusted decoded claim.
const record = {
  txid: 'c39eb9e05ccb707b7737f0d7e661dd3645b7165c4de2079232e8bec462bbac58',
  nout: 0,
  'sd-hash': '31cd94c1062a7002dd265cef3280d3073e75465aeb3bed53ef032b7c3555990df689bd90aad8731dc79148ee401e4350',
  'raw-transaction':
    'AQAAAAFH_mu8LvIY2xAYcYJ-dbZFjs8UDusXm_Cm3dT8GCSNwwEAAABrSDBFAiEA4f6tK0hlB-kXYSSREzPVVWjunDvExxVq8wqz' +
    '069CDx8CIC7gHY7KoRvSxoAX-3MhkGYuTtUGaM-YiBwrtE5AaGNGASEDcdQi6HQo8Pzy4aq1Vv7cTDTbLpSbB1pE_7hq0eSEVGX_' +
    '____AqCGAQAAAAAA_WEBtRVFbmdlZGV0bGVuLWhvc29rLXMyZTRNLAEACrgBCp4BCjB5VzXYbJ9amYzHV2VwHPLrscacVhjMsvhK' +
    'W8pbFPBVzc5msgdsX-Ke2qGlOWO37lQSJ0VuZ2VkZXRsZW4gaG9zb2sgMiBldmFkIDQgcmVzeiA0ODBwLm1wNBif_8yFASIJdmlk' +
    'ZW8vbXA0MjAxzZTBBipwAt0mXO8ygNMHPnVGWus77VPvAyt8NVWZDfaJvZCq2HMdx5FI7kAeQ1AaBE5vbmUorNX32AZaCQjUBhDk' +
    'AhiVG0IVRW5nZWRldGxlbiBob3NvayBTMkU0UkEqP2h0dHBzOi8vdGh1bWJzLm9keWNkbi5jb20vYTg2NzZkYThlNDc0Y2FmMmI1' +
    'MGI0NDNkYTY2NjI0ODMud2VicFoQZmlsbSAmIGFuaW1hdGlvbmICCD5tdXapFDEXwWdey5ef7y8ovuHE56YbZDHCiKwGrZIAAAAA' +
    'ABl2qRQxF8FnXsuXn-8vKL7hxOemG2QxwoisAAAAAA',
};
const outpoint = record.txid + ':0';

describe('legacy playback', () => {
  it('reads the descriptor hash and type from the transaction', async () => {
    await expect(verifiedStreamSource(outpoint, record)).resolves.toEqual({
      sdHash: record['sd-hash'],
      mediaType: 'video/mp4',
    });
  });

  it('checks the v1 descriptor against the selected output', async () => {
    const v1 = {
      txid: 'afc9bc2db20991e2eda109ecfd45c61ccdbb92136b21a9b84460e31b40d9df6d',
      nout: 1,
      'sd-hash': '3fe8e73f218c3df960c5a030359f052a10858aee12a2339f924c81bb667802fb48b9b8daba5f0e792c48183caafe7079',
      'raw-transaction':
        'AQAAAAEUMQeFrXkvcJFCg51tLmBfGFsRqYJp8_HbdJT7x_4q-QEAAABrSDBFAiEAwXarPjoy3-mrYES6z901yPAr-_hCuMd3eR0s' +
        '9pWtVVwCIEN2Ky1ARIFtFLwQAY5hr8SXNOEnopOFukwFfeyGJuJUASEDN4RGT-Ceyof-f8J8eAadmOTAO3CZyPe6gbgQYyoy_Wn_' +
        '____AhCL9QUAAAAAGXapFDkUOBbO3TOM-673dGRhZJY7UIuyiKwA4fUFAAAAAO-1DmJyeWNlc2Nvcml2ZXIxTMIIARABGrsBCAES' +
        'dAgEEAEaFVBsYXlpbmcgd2l0aCBNYXZpY1BybyJHUGxheWluZyB3aXRoIHRoZSBtYXZpYyBwcm8gb3ZlciB0aGUgQ08gcml2ZXIg' +
        'aW4gdGhlIGJhc3Ryb3AgdGV4YXMgYXJlYS4qADIETm9uZTgASgBSAFoAGkEIARABGjA_6Oc_IYw9-WDFoDA1nwUqEIWK7hKiM5-S' +
        'TIG7ZngC-0i5uNq6Xw55LEgYPKr-cHkiCXZpZGVvL21wNG11dqkUlxksDHg-nrSDkd0U0xPvjHhOB8yIrAAAAAA',
    };
    const id = v1.txid + ':1';
    await expect(verifiedStreamSource(id, v1)).resolves.toEqual({ sdHash: v1['sd-hash'], mediaType: 'video/mp4' });
    await expect(verifiedStreamSource(id, { ...v1, 'sd-hash': record['sd-hash'] })).rejects.toThrow('descriptor hash');
  });

  it('rejects substitutions of the output, raw transaction or descriptor locator', async () => {
    await expect(verifiedStreamSource(record.txid + ':1', record)).rejects.toThrow('outpoint');
    const changed = { ...record, 'raw-transaction': 'X' + record['raw-transaction'].slice(1) };
    await expect(verifiedStreamSource(outpoint, changed)).rejects.toThrow('transaction');
    const swapped = { ...record, 'sd-hash': 'a'.repeat(96) };
    await expect(verifiedStreamSource(outpoint, swapped)).rejects.toThrow('descriptor hash');
  });

  it('maps inclusive single ranges to bounded plaintext slices', () => {
    expect(byteRange(null, 10)).toEqual({ start: 0, end: 10 });
    expect(byteRange('bytes=0-0', 10)).toEqual({ start: 0, end: 1 });
    expect(byteRange('bytes=5-', 10)).toEqual({ start: 5, end: 10 });
    expect(byteRange('bytes=5-40', 10)).toEqual({ start: 5, end: 10 });
    expect(byteRange('bytes=-2', 10)).toEqual({ start: 8, end: 10 });
    for (const range of ['10-', '5-4', '-0', '-', '0-3,5-8']) expect(byteRange('bytes=' + range, 10)).toBeNull();
  });
});
