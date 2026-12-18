// A wallet for tests: the browser wallet API the page calls, over a real key
// made here, RSA (ANS-104 type 1) or secp256k1 (type 3). It decrypts as
// PermawebOS does (or as Wander does, with `flavor: 'wander'`), and its
// dispatch keeps each bundle here, a local sink: nothing reaches a bundler.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ArweaveSigner, DataItem, createData } from 'warp-arbundles';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';

const OAEP_LABEL_PREFIX = 'permawebos:dapp-oaep:v1:';
const ECIES_INFO_PREFIX = 'permawebos:dapp-ecies:v1:';

const base64Url = (bytes) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest();

// EIP-191 `personal_sign` of the deep hash, `r ‖ s ‖ v` with v = 27 + recovery.
function ethereumSigner(secret) {
  return {
    publicKey: Buffer.from(secp256k1.getPublicKey(secret, false)),
    signatureType: 3,
    signatureLength: 65,
    ownerLength: 65,
    async sign(message) {
      const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${message.length}`);
      const digest = keccak_256(Buffer.concat([prefix, Buffer.from(message)]));
      const signature = secp256k1.sign(digest, secret, { prehash: false, format: 'recovered' });
      return Uint8Array.from([...signature.subarray(1), signature[0] + 27]);
    },
  };
}

// PermawebOS `ECIES-secp256k1` v1, opened with the account's secret key.
export async function eciesUnwrap(secret, wrapped, label) {
  const [ephemeral, iv, sealed] = [wrapped.subarray(0, 33), wrapped.subarray(33, 45), wrapped.subarray(45)];
  const shared = secp256k1.getSharedSecret(secret, ephemeral, true).subarray(1);
  const info = Buffer.concat([Buffer.from(ECIES_INFO_PREFIX), Buffer.from(label)]);
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, ephemeral, info, 32));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
}

// An ANS-104 binary bundle, read back item by item: each item's bytes give
// the ID its header names.
export async function readBundle(bytes) {
  const integer = (offset) => {
    assert.ok(bytes.subarray(offset + 6, offset + 32).every((byte) => byte === 0));
    return bytes.readUIntLE(offset, 6);
  };
  const count = integer(0);
  const items = [];
  let offset = 32 + 64 * count;
  for (let index = 0; index < count; index++) {
    const header = 32 + 64 * index;
    const size = integer(header);
    const item = new DataItem(bytes.subarray(offset, offset + size));
    assert.equal(await item.id, base64Url(bytes.subarray(header + 32, header + 64)));
    items.push(item);
    offset += size;
  }
  assert.equal(offset, bytes.length);
  return items;
}

export function testWallet(kind = 'rsa', flavor = 'permaweb') {
  const dispatched = [];
  let key;
  let signer;
  let address;
  let publicKey;
  let decrypt;
  if (kind === 'rsa') {
    const jwk = (key = generateWallet());
    const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
    signer = new ArweaveSigner(jwk);
    address = walletAddress(jwk);
    publicKey = jwk.n;
    decrypt = async (data, options) => {
      assert.equal(options?.name, 'RSA-OAEP');
      const label = flavor === 'wander' ? undefined : Buffer.concat([Buffer.from(OAEP_LABEL_PREFIX), options.label]);
      if (flavor === 'wander') assert.equal(options.label, undefined);
      return crypto.privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: label },
        Buffer.from(data)
      );
    };
  } else {
    const secret = (key = secp256k1.utils.randomSecretKey());
    const compressed = secp256k1.getPublicKey(secret, true);
    signer = ethereumSigner(secret);
    address = base64Url(sha256(compressed));
    publicKey = base64Url(compressed);
    decrypt = async (data, options) => {
      assert.equal(options?.name, 'ECIES-secp256k1');
      // As PermawebOS: an ECIES label is text (`browserWalletApi.ts` `eciesLabel`).
      assert.equal(typeof options.label, 'string', 'Invalid decryption options.');
      return eciesUnwrap(secret, Buffer.from(data), options.label);
    };
  }
  const provider = {
    connect: async () => {},
    getActiveAddress: async () => address,
    getActivePublicKey: async () => publicKey,
    async signDataItem({ data, tags }) {
      const item = createData(Buffer.from(data), signer, { tags });
      await item.sign(signer);
      return new Uint8Array(item.getRaw());
    },
    async batchSignDataItem(items) {
      provider.batches.push(items.length);
      return Promise.all(items.map((item) => provider.signDataItem(item)));
    },
    async dispatch(transaction) {
      const json = typeof transaction.toJSON === 'function' ? transaction.toJSON() : transaction;
      const tags = json.tags.map(({ name, value }) => [
        Buffer.from(name, 'base64url').toString(),
        Buffer.from(value, 'base64url').toString(),
      ]);
      assert.deepEqual(tags, [
        ['Bundle-Format', 'binary'],
        ['Bundle-Version', '2.0.0'],
      ]);
      assert.ok(!json.target && json.quantity === '0');
      const items = await readBundle(Buffer.from(json.data, 'base64url'));
      dispatched.push(items);
      return { id: base64Url(crypto.randomBytes(32)), type: 'BUNDLED' };
    },
    decrypt: async (data, options) => new Uint8Array(await decrypt(data, options)),
    events: { on() {} },
    batches: [],
  };
  return { kind, flavor, address, publicKey, key, provider, dispatched };
}

// The page's choice for this wallet, signed in.
export function browserWallet(wallet) {
  return { provider: wallet.flavor, address: wallet.address };
}
