// Legacy Odysee wallets and channel claims made the way lbry-sdk and the LBRY
// chain make them, with node:crypto alone, so the page's decryptor and key
// derivation (noble, WebCrypto) are checked against a second implementation.
// Test keys only: every key here is generated for a test and published nowhere.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const ORDER = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest();
const hash160 = (bytes) => crypto.createHash('ripemd160').update(sha256(bytes)).digest();

// `better_aes_encrypt` (lbry-sdk `lbry/crypto/crypt.py`), as `Wallet.pack`
// uses it: the JSON deflated first unless `raw`.
export function betterAesEncrypt(password, bytes, { N = 8192, r = 16, p = 1 } = {}) {
  const iv = crypto.randomBytes(16);
  const key = crypto.scryptSync(Buffer.from(password, 'utf8'), iv, 32, { N, r, p, maxmem: 256 * 1024 * 1024 });
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from(`s:${N}:${r}:${p}:`), iv, body]).toString('base64');
}

export function packWallet(password, wallet, { raw = false } = {}) {
  const json = Buffer.from(JSON.stringify(wallet));
  return betterAesEncrypt(password, raw ? json : zlib.deflateSync(json));
}

// `aes_encrypt`: an encrypted account's seed and extended key.
export function aesEncrypt(password, text) {
  const iv = crypto.randomBytes(16);
  const key = sha256(sha256(Buffer.from(password, 'utf8')));
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
}

export function base58Check(payload) {
  const bytes = Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]);
  let value = BigInt('0x' + (bytes.toString('hex') || '0'));
  let text = '';
  for (; value > 0n; value /= 58n) text = BASE58[Number(value % 58n)] + text;
  for (const byte of bytes) {
    if (byte) break;
    text = '1' + text;
  }
  return text;
}

export function publicKey(privateKey, compressed = true) {
  const ecdh = crypto.createECDH('secp256k1');
  ecdh.setPrivateKey(privateKey);
  return ecdh.getPublicKey(null, compressed ? 'compressed' : 'uncompressed');
}

export function randomPrivateKey() {
  for (;;) {
    const key = crypto.randomBytes(32);
    const value = BigInt('0x' + key.toString('hex'));
    if (value > 0n && value < ORDER) return key;
  }
}

// BIP-32, as lbry-sdk's `bip32.py`: the master key of a seed, and a normal
// child (`HMAC-SHA512(chain code, compressed public key || index)`).
export function masterKey(seed) {
  const digest = crypto.createHmac('sha512', 'Bitcoin seed').update(seed).digest();
  return { key: digest.subarray(0, 32), chainCode: digest.subarray(32) };
}

export function childKey({ key, chainCode }, index) {
  const data = Buffer.alloc(37);
  publicKey(key).copy(data);
  data.writeUInt32BE(index, 33);
  const digest = crypto.createHmac('sha512', chainCode).update(data).digest();
  const child = (BigInt('0x' + digest.subarray(0, 32).toString('hex')) + BigInt('0x' + key.toString('hex'))) % ORDER;
  return { key: Buffer.from(child.toString(16).padStart(64, '0'), 'hex'), chainCode: digest.subarray(32) };
}

export function extendedPrivateKey({ key, chainCode }) {
  return base58Check(
    Buffer.concat([Buffer.from('0488ade4', 'hex'), Buffer.alloc(9), chainCode, Buffer.from([0]), key])
  );
}

// A channel key as a wallet certificate: PKCS #8 (coincurve) or SEC1 (ecdsa).
export function channelPem(privateKey, type = 'pkcs8') {
  const point = publicKey(privateKey, false);
  const b64 = (bytes) => bytes.toString('base64url');
  const jwk = {
    kty: 'EC',
    crv: 'secp256k1',
    d: b64(privateKey),
    x: b64(point.subarray(1, 33)),
    y: b64(point.subarray(33)),
  };
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' }).export({ type, format: 'pem' });
}

// `PrivateKey.address`: the key's LBRY address, the certificate's label.
export function lbryAddress(compressedPublicKey) {
  return base58Check(Buffer.concat([Buffer.from([0x55]), hash160(compressedPublicKey)]));
}

// A wallet as lbry-sdk's `Wallet.to_dict` writes it: one account whose key is
// `root` (its channel keys are `m/2/<n>`), and certificates by address.
export function walletDict({ root, certificates = [], password, encrypted = false } = {}) {
  const privateKey = root ? extendedPrivateKey(root) : '';
  return {
    version: 1,
    name: 'My Wallet',
    preferences: {},
    accounts: [
      {
        ledger: 'lbc_mainnet',
        name: 'Account #1',
        seed: '',
        encrypted,
        private_key: encrypted ? aesEncrypt(password, privateKey) : privateKey,
        public_key: '',
        address_generator: { name: 'deterministic-chain' },
        modified_on: 1700000000,
        certificates: Object.fromEntries(certificates.map((key) => [lbryAddress(publicKey(key)), channelPem(key)])),
      },
    ],
  };
}

function push(bytes) {
  if (bytes.length < 0x4c) return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  if (bytes.length < 0x100) return Buffer.concat([Buffer.from([0x4c, bytes.length]), bytes]);
  const length = Buffer.alloc(2);
  length.writeUInt16LE(bytes.length);
  return Buffer.concat([Buffer.from([0x4d]), length, bytes]);
}

function field(number, value) {
  const varint = (n) => {
    const out = [];
    for (; n >= 0x80; n >>>= 7) out.push((n & 0x7f) | 0x80);
    out.push(n);
    return Buffer.from(out);
  };
  return Buffer.concat([varint((number << 3) | 2), varint(value.length), value]);
}

// An unsigned v2 channel claim (`Claim.channel.public_key` as a secp256k1
// SubjectPublicKeyInfo, and `Claim.thumbnail.url` when given) in a
// one-input, one-output transaction, and the claim ID the chain gives its
// output: HASH160 of the outpoint, in display order.
export function channelClaimTransaction(
  name,
  compressedPublicKey,
  { title = name, thumbnail = '', previous = crypto.randomBytes(32) } = {}
) {
  const point = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex'), compressedPublicKey]),
    format: 'der',
    type: 'spki',
  });
  const spki = point.export({ format: 'der', type: 'spki' });
  const claim = Buffer.concat([
    Buffer.from([0]),
    field(2, field(1, spki)),
    field(8, Buffer.from(title)),
    thumbnail ? field(10, field(5, Buffer.from(thumbnail))) : Buffer.alloc(0),
  ]);
  const payment = Buffer.concat([
    Buffer.from('76a914', 'hex'),
    hash160(compressedPublicKey),
    Buffer.from('88ac', 'hex'),
  ]);
  const script = Buffer.concat([
    Buffer.from([0xb5]),
    push(Buffer.from(name)),
    push(claim),
    Buffer.from([0x6d, 0x75]),
    payment,
  ]);
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(1000000n);
  const raw = Buffer.concat([
    Buffer.from('01000000', 'hex'),
    Buffer.from([1]),
    previous,
    Buffer.alloc(4),
    Buffer.from([0]),
    Buffer.from('ffffffff', 'hex'),
    Buffer.from([1]),
    amount,
    Buffer.from([script.length]),
    script,
    Buffer.alloc(4),
  ]);
  const hash = sha256(sha256(raw));
  const outpoint = Buffer.concat([hash, Buffer.alloc(4)]);
  return {
    raw,
    txid: Buffer.from(hash).reverse().toString('hex'),
    claimId: Buffer.from(hash160(outpoint)).reverse().toString('hex'),
  };
}
