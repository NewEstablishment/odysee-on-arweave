// The legacy wallet migration (`ui/util/legacyWallet.ts`) and the recovery
// kit (`ui/util/recoveryKit.ts`), against genuine lbry-sdk wallet-sync
// payloads (`tests/fixtures/legacy-wallet`) and wallets made here the way
// lbry-sdk makes them, with node:crypto.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';

import {
  LegacyWalletError,
  channelKeyFromPem,
  childKey,
  legacyChannelKeys,
  openLegacyWallet,
} from '../../ui/util/legacyWallet.ts';
import { fetchLegacyChannel, legacyChannelAddress } from '../../ui/util/legacyChannels.ts';
import { recoveryKitFilename, recoveryKitKeyfile, recoveryKitText, secp256k1Jwk } from '../../ui/util/recoveryKit.ts';
import {
  betterAesEncrypt,
  channelClaimTransaction,
  channelPem,
  childKey as nodeChildKey,
  masterKey,
  packWallet,
  publicKey,
  randomPrivateKey,
  walletDict,
} from './legacy-wallet-fixture.mjs';

const fixtures = new URL('../fixtures/legacy-wallet/', import.meta.url);
const fixture = (name) => readFile(new URL(name, fixtures), 'utf8');
const problem = (expected) => (error) => error instanceof LegacyWalletError && error.problem === expected;
const scalars = (wallet) => wallet.keys.map((key) => key.privateKeyHex).sort();

// Every case of the importer's sweep: genuine `Wallet.pack` output.
const manifest = JSON.parse(await fixture('manifest.json'));
assert.equal(manifest.cases.length, 11);
for (const { file, password, expectKeys, expectError } of manifest.cases) {
  const blob = await fixture(file);
  if (expectError) {
    await assert.rejects(openLegacyWallet(blob, [password]), LegacyWalletError, `${file} (${password}) must fail`);
  } else {
    assert.deepEqual(scalars(await openLegacyWallet(blob, [password])), [...expectKeys].sort(), file);
  }
}
const sweep = Object.fromEntries(
  await Promise.all(manifest.cases.map(async ({ file }) => [file, await fixture(file)]))
);
await assert.rejects(openLegacyWallet(sweep['password-single.b64'], ['wrong']), problem('password'));
await assert.rejects(openLegacyWallet(sweep['tampered.b64'], ['']), problem('password'));
await assert.rejects(openLegacyWallet(sweep['malformed.b64'], ['']), problem('blob'));
for (const file of ['bad-cert.b64', 'accounts-not-array.b64', 'certs-array.b64']) {
  await assert.rejects(openLegacyWallet(sweep[file], ['']), problem('wallet'), file);
}

// Passwords in the page's order: empty, the saved one, then the user's.
const hunter = await openLegacyWallet(sweep['password-single.b64'], ['', null, undefined, 'hunter2']);
assert.deepEqual(scalars(hunter), ['ae52017e5142d4cc4b1d8059ce78d7e9d8e1754c67720d08ad48d489ecc4ca27']);
await assert.rejects(openLegacyWallet(sweep['password-single.b64'], ['', null]), problem('password'));

// lbry-sdk's own wallet-sync output, and the Erlang migration corpus' key.
const sdk = await openLegacyWallet(await fixture('sdk-empty-password.b64'), ['']);
assert.deepEqual(scalars(sdk), [(await fixture('sdk-empty-password.scalar.hex')).trim()]);
const corpus = JSON.parse(await fixture('erlang-corpus-vector.json'));
const corpusKey = channelKeyFromPem(corpus.pem);
assert.equal(corpusKey.privateKeyHex, corpus.scalarHex);
assert.deepEqual(secp256k1Jwk(corpusKey.privateKeyHex), {
  kty: 'EC',
  crv: 'secp256k1',
  x: corpus.erlangJwk.x,
  y: corpus.erlangJwk.y,
  d: corpus.erlangJwk.d,
});

// Both PEM forms of a channel key; no other curve.
const certificateKey = randomPrivateKey();
for (const type of ['pkcs8', 'sec1']) {
  assert.deepEqual(channelKeyFromPem(channelPem(certificateKey, type)), {
    privateKeyHex: certificateKey.toString('hex'),
    publicKeyCompressed: publicKey(certificateKey).toString('hex'),
  });
}
const p256 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
for (const type of ['pkcs8', 'sec1']) {
  assert.throws(() => channelKeyFromPem(p256.export({ type, format: 'pem' })), problem('wallet'));
}

// Wallets made here: `Wallet.pack` (deflated) and the bare primitive, at the
// cost lbry-sdk writes and a cheaper one. A cost past the page's bound is
// refused before scrypt runs.
const certified = walletDict({ certificates: [certificateKey] });
for (const options of [{}, { raw: true }]) {
  const wallet = await openLegacyWallet(packWallet('pw', certified, options), ['', 'pw']);
  assert.deepEqual(scalars(wallet), [certificateKey.toString('hex')]);
}
const cheap = betterAesEncrypt('', Buffer.from(JSON.stringify(certified)), { N: 1024, r: 8, p: 1 });
assert.deepEqual(scalars(await openLegacyWallet(cheap, [''])), [certificateKey.toString('hex')]);
const header = (cost) => Buffer.concat([Buffer.from(cost), crypto.randomBytes(32)]).toString('base64');
for (const cost of ['s:1048576:8:1:', 's:8192:64:1:', 's:8192:16:9:', 's:8191:16:1:', 'x:8192:16:1:']) {
  await assert.rejects(openLegacyWallet(header(cost), ['']), problem('blob'), cost);
}

// BIP-32 children as lbry-sdk's `bip32.py` makes them.
const root = masterKey(crypto.randomBytes(64));
for (const index of [0, 1, 2, 77]) {
  const ours = childKey({ key: new Uint8Array(root.key), chainCode: new Uint8Array(root.chainCode) }, index);
  const theirs = nodeChildKey(root, index);
  assert.equal(Buffer.from(ours.key).toString('hex'), theirs.key.toString('hex'));
  assert.equal(Buffer.from(ours.chainCode).toString('hex'), theirs.chainCode.toString('hex'));
}

// Matching keys to channels whose claims a node serves. The claim reads go to
// a local server holding the claims' transactions at the claim table's path.
const channels = nodeChildKey(root, 2);
const derivedKey = nodeChildKey(channels, 5).key;
const strangerKey = randomPrivateKey();
const claims = {
  derived: channelClaimTransaction('@derived', publicKey(derivedKey)),
  certified: channelClaimTransaction('@certified', publicKey(certificateKey)),
  stranger: channelClaimTransaction('@stranger', publicKey(strangerKey)),
};
const table = new Map(Object.values(claims).map((claim) => [`~lbry@1.0/claims/${claim.claimId}`, claim.raw]));
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://node');
  const raw = url.pathname === '/~cache@1.0/read/raw' && table.get(url.searchParams.get('read'));
  response.writeHead(raw ? 200 : 404).end(raw || '');
});
const node = await listen(server);
try {
  const read = (claimId) => fetchLegacyChannel(node, claimId);
  const derived = await read(claims.derived.claimId);
  assert.equal(derived.name, '@derived');
  assert.equal(derived.public_key, publicKey(derivedKey).toString('hex'));
  assert.equal(derived.owner, crypto.createHash('sha256').update(publicKey(derivedKey)).digest('base64url'));
  assert.equal(derived.owner, await legacyChannelAddress(derived.public_key));
  assert.equal(await read('0'.repeat(40)), null);

  const listed = [claims.derived.claimId, claims.certified.claimId, claims.stranger.claimId, '0'.repeat(40)];
  const wallet = await openLegacyWallet(packWallet('', walletDict({ root, certificates: [certificateKey] })), ['']);
  const keys = await legacyChannelKeys(wallet, listed, read);
  assert.deepEqual(
    keys.map(({ claimId, name, privateKeyHex }) => ({ claimId, name, privateKeyHex })),
    [
      { claimId: claims.derived.claimId, name: '@derived', privateKeyHex: derivedKey.toString('hex') },
      { claimId: claims.certified.claimId, name: '@certified', privateKeyHex: certificateKey.toString('hex') },
    ],
    'the wallet keys only the channels whose claim holds its key'
  );
  assert.equal(keys[0].address, derived.owner);

  // An encrypted account holds its key encrypted with the wallet password.
  const locked = packWallet('pw', walletDict({ root, password: 'pw', encrypted: true }));
  const unlocked = await legacyChannelKeys(await openLegacyWallet(locked, ['', 'pw']), listed, read);
  assert.deepEqual(
    unlocked.map((key) => key.privateKeyHex),
    [derivedKey.toString('hex')]
  );

  // A key the wallet does not hold is never taken on the claim's word.
  assert.deepEqual(
    await legacyChannelKeys(await openLegacyWallet(packWallet('', walletDict()), ['']), listed, read),
    []
  );
  // A failed read of a claim is an error, not a channel left out.
  await assert.rejects(
    legacyChannelKeys(wallet, listed, () => Promise.reject(new Error('node down'))),
    /node down/
  );
} finally {
  server.close();
}

// The recovery kit.
const channelKit = {
  name: '@derived',
  address: await legacyChannelAddress(publicKey(derivedKey).toString('hex')),
  claimId: claims.derived.claimId,
  key: { type: 'secp256k1', privateKeyHex: derivedKey.toString('hex') },
};
const kitText = recoveryKitText(channelKit, new Date('2026-12-17T00:00:00Z'));
assert.equal(recoveryKitFilename(channelKit), 'odysee-recovery-kit-derived.txt');
assert.match(kitText, new RegExp(`^0x${derivedKey.toString('hex')}$`, 'm'));
assert.match(kitText, /PermawebOS/);
assert.match(kitText, /Wander/);
assert.match(kitText, new RegExp(channelKit.claimId));
const kitJwk = JSON.parse(kitText.trim().split('\n').at(-1));
assert.deepEqual(kitJwk, recoveryKitKeyfile(channelKit));
assert.equal(Buffer.from(kitJwk.d, 'base64url').toString('hex'), derivedKey.toString('hex'));
assert.equal(
  Buffer.concat([Buffer.from([4]), Buffer.from(kitJwk.x, 'base64url'), Buffer.from(kitJwk.y, 'base64url')]).toString(
    'hex'
  ),
  publicKey(derivedKey, false).toString('hex')
);
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
const rsaKit = recoveryKitText({
  name: 'Gateway Wallet',
  address: 'x'.repeat(43),
  key: { type: 'rsa', jwk: { ...rsa, extra: 1 } },
});
assert.doesNotMatch(rsaKit, /^0x/m);
assert.deepEqual(JSON.parse(rsaKit.trim().split('\n').at(-1)), {
  kty: 'RSA',
  n: rsa.n,
  e: rsa.e,
  d: rsa.d,
  p: rsa.p,
  q: rsa.q,
  dp: rsa.dp,
  dq: rsa.dq,
  qi: rsa.qi,
});
assert.equal(
  recoveryKitFilename({ name: 'Gateway Wallet', address: 'abc', key: channelKit.key }),
  'odysee-recovery-kit-Gateway-Wallet.txt'
);
assert.throws(() => secp256k1Jwk('00'.repeat(32)));

console.log('legacy wallet tests passed');

// A loopback port of the test range, as the node and stand-in use.
async function listen(server) {
  for (let port = 19690; port < 19700; port++) {
    const bound = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (bound) return `http://127.0.0.1:${port}`;
  }
  throw new Error('No free port in 19690-19699');
}
