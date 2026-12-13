import assert from 'node:assert/strict';
import { constants, createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { homepageBase } from '../../build/homepage.mjs';
import { homepagePath, readHomepage } from '../../ui/util/homepageReceipt.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { n } = publicKey.export({ format: 'jwk' });
const address = createHash('sha256').update(Buffer.from(n, 'base64url')).digest('base64url');
const plan = 'P'.repeat(43);
const base = homepageBase(plan);
const body = JSON.stringify({ categories: { music: { immutableIds: ['song'] } } });
const fields = {
  'ao-types': 'atom=("complete"), integer=("category-count" "created-at" "epoch-hour")',
  'cache-control': 'store, max-age=3600',
  'category-count': '1',
  complete: 'true',
  'content-digest': 'sha-256=:' + createHash('sha256').update(body).digest('base64') + ':',
  'content-hash': 'H'.repeat(43),
  'content-type': 'application/json',
  'created-at': '7200',
  'epoch-hour': '2',
  language: 'en',
  plan,
  schema: 'odysee-homepage@1.0',
  type: 'homepage-snapshot',
};

function unsigned(message) {
  const keys = Object.keys(message).map((name) => JSON.stringify(name));
  const mac = createHmac('sha256', 'ao');
  for (const key of keys) mac.update(key + ': ' + message[JSON.parse(key)] + '\n');
  mac.update('"@signature-params": (' + keys.join(' ') + ');alg="hmac-sha256";keyid="hmac:constant:ao"');
  return mac.digest('base64url');
}

const request = unsigned({ 'ao-types': 'integer=("hour")', hour: '2', language: 'en', '@path': 'homepage' });
const hashpath = 'ao:' + base + '/ao:' + request + '.' + unsigned(fields);
const params = '("hashpath");alg="rsa-pss-sha512";keyid="' + address + '";public-key="' + n + '"';
const signature = sign('sha512', Buffer.from('"hashpath": ' + hashpath + '\n"@signature-params": ' + params), {
  key: privateKey,
  padding: constants.RSA_PKCS1_PSS_PADDING,
  saltLength: 64,
});

function read({ headers, data, signer, script, expectedPlan, language, hour } = {}) {
  const response = new Response(data ?? body, {
    headers: {
      ...fields,
      hashpath,
      'signature-input': 'node=' + params,
      signature: 'node=:' + signature.toString('base64') + ':',
      ...headers,
    },
  });
  return readHomepage(response, signer ?? address, script ?? base, expectedPlan ?? plan, language ?? 'en', hour ?? 2);
}

test('selects the Lua script before applying the isolated hour request on any host', () => {
  const script = 'S'.repeat(43);
  assert.equal(
    homepagePath(script, 'en', 2),
    `/~message@1.0&script=(${script}~lua@5.3a)/(&?path=script)/(&language=en&hour+integer=2?path=homepage)`
  );
});

test('accepts a signed complete hour and dates each row', async () => {
  assert.deepEqual((await read()).categories.music, { immutableIds: ['song'], snapshotCreatedAt: 7200 });
});

for (const [reason, change] of Object.entries({
  partial: { headers: { complete: 'false', 'cache-control': 'no-store' } },
  body: { data: body.replace('song', 'other') },
  script: { script: 'S'.repeat(43) },
  plan: { expectedPlan: 'Q'.repeat(43) },
  language: { language: 'de' },
  hour: { hour: 3 },
  signer: { signer: 'X'.repeat(43) },
  signature: { headers: { signature: 'node=:AAAA:' } },
  hashpath: { headers: { hashpath: hashpath + 'a' } },
  metadata: { headers: { 'content-hash': 'X'.repeat(43) } },
})) {
  test('rejects a mismatched or incomplete response (' + reason + ')', async () => {
    await assert.rejects(read(change), /homepage/);
  });
}
