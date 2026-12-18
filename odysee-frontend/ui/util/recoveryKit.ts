// A recovery kit: one account's private key, in a text file the user keeps.
// It is made in the page (or by the operator's `tools/recovery-kit-email.mjs`)
// and goes nowhere else. A channel key is given as the `0x` hex an Ethereum
// key import takes and as a JWK keyfile; an Arweave key as its JWK keyfile.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToBase64Url, hexToBytes } from './lbryClaim.ts';

export type RecoveryKitAccount = {
  // `@channel` for a channel, or the wallet's name.
  name: string;
  address: string;
  claimId?: string;
  key: { type: 'secp256k1'; privateKeyHex: string } | { type: 'rsa'; jwk: JsonWebKey };
};

export function secp256k1Jwk(privateKeyHex: string): JsonWebKey {
  const d = hexToBytes(privateKeyHex.replace(/^0x/i, ''));
  if (d?.length !== 32 || !secp256k1.utils.isValidSecretKey(d)) throw new Error('Invalid secp256k1 private key');
  const point = secp256k1.getPublicKey(d, false);
  return {
    kty: 'EC',
    crv: 'secp256k1',
    x: bytesToBase64Url(point.subarray(1, 33)),
    y: bytesToBase64Url(point.subarray(33)),
    d: bytesToBase64Url(d),
  };
}

// The keyfile of the account: what a wallet's "open file" import reads.
export function recoveryKitKeyfile(account: RecoveryKitAccount): JsonWebKey {
  if (account.key.type === 'secp256k1') return secp256k1Jwk(account.key.privateKeyHex);
  const { kty, n, e, d, p, q, dp, dq, qi } = account.key.jwk;
  if (kty !== 'RSA' || !n || !e || !d) throw new Error('Invalid Arweave key');
  return { kty, n, e, d, p, q, dp, dq, qi };
}

export function recoveryKitFilename(account: RecoveryKitAccount): string {
  const name = account.name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || account.address.slice(0, 8);
  return `odysee-recovery-kit-${name}.txt`;
}

export function recoveryKitText(account: RecoveryKitAccount, made: Date = new Date()): string {
  const keyfile = JSON.stringify(recoveryKitKeyfile(account));
  const hex = account.key.type === 'secp256k1' ? `0x${account.key.privateKeyHex}` : '';
  const channel = Boolean(hex);
  const lines = [
    'Odysee recovery kit',
    '===================',
    '',
    `This file holds the private key of ${account.name} on Odysee. Whoever has it`,
    'controls the account, and Odysee keeps no copy: if you lose it and your wallet,',
    'nobody can give the account back. Keep it offline and share it with no one.',
    '',
    `Account:   ${account.name}`,
    ...(account.claimId ? [`Claim ID:  ${account.claimId}`] : []),
    `Address:   ${account.address}`,
    `Key:       ${channel ? 'secp256k1 (your LBRY channel key)' : 'Arweave RSA'}`,
    `Made:      ${made.toISOString()}`,
    '',
    'To use the account in a wallet',
    '------------------------------',
    'PermawebOS: choose Import wallet ("Import seed or account" in older versions).',
    channel
      ? '  Choose "Ethereum key" and paste the private key below, or save the keyfile'
      : '  Save the keyfile below as a file ending in .json and open it with "Open file".',
    ...(channel ? ['  below as a file ending in .json and open it with "Open file".'] : []),
    channel
      ? 'Wander: Wander does not hold this kind of key yet. Use PermawebOS.'
      : 'Wander: add a wallet, choose to import a keyfile, and pick the .json file.',
    'Then go to odysee.com and sign in with that wallet.',
    '',
    ...(channel ? ['Private key (hex)', '-----------------', hex, ''] : []),
    'Keyfile (JWK)',
    '-------------',
    keyfile,
    '',
  ];
  return lines.join('\n');
}

// The browser saves the kit; it is never uploaded.
export function downloadRecoveryKit(account: RecoveryKitAccount) {
  const url = URL.createObjectURL(new Blob([recoveryKitText(account)], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = recoveryKitFilename(account);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
