// The operator's welcome email (`tools/recovery-kit-email.mjs`): a wallet made
// as lbry-sdk makes it, its channel claims served at the claim table's path,
// and the .eml it writes read back. Nothing is sent.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  channelClaimTransaction,
  childKey,
  masterKey,
  packWallet,
  publicKey,
  randomPrivateKey,
  walletDict,
} from './legacy-wallet-fixture.mjs';

const run = promisify(execFile);
const script = new URL('../../tools/recovery-kit-email.mjs', import.meta.url).pathname;
const tool = (args, env = {}) =>
  run(process.execPath, ['--experimental-strip-types', script, ...args], { env: { ...process.env, ...env } });

const root = masterKey(randomPrivateKey());
const derivedKey = childKey(childKey(root, 2), 1).key;
const certificateKey = randomPrivateKey();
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
const dir = await mkdtemp(path.join(os.tmpdir(), 'recovery-kit-email-'));

try {
  const walletFile = path.join(dir, 'wallet.b64');
  await writeFile(walletFile, packWallet('s3cret', walletDict({ root, certificates: [certificateKey] })));
  const out = path.join(dir, 'out');
  const claimArgs = Object.values(claims).flatMap((claim) => ['--claim-id', claim.claimId]);
  const args = ['--wallet', walletFile, '--node', node, ...claimArgs, '--to', 'user@example.com', '--out', out];

  const help = await tool(['--help']);
  assert.match(help.stdout, /NEVER SENDS EMAIL/);

  // The wrong password opens nothing and writes nothing.
  await assert.rejects(tool(args), /password/i);
  await assert.rejects(tool([...args, '--password-env', 'KIT_PASSWORD'], { KIT_PASSWORD: 'wrong' }), /password/i);
  await assert.rejects(readdir(out));

  const { stdout } = await tool([...args, '--password-env', 'KIT_PASSWORD', '--shutdown-date', '1 March 2027'], {
    KIT_PASSWORD: 's3cret',
  });
  assert.match(stdout, /not sent/);
  const [name] = await readdir(out);
  assert.equal(name, 'user@example.com.eml');
  const file = path.join(out, name);
  assert.equal((await stat(file)).mode & 0o777, 0o600, 'the email holds private keys');
  const eml = await readFile(file, 'utf8');
  assert.match(eml, /^Subject: Welcome to new Odysee\.com \+ your recovery kit\r$/m);
  assert.match(eml, /^To: user@example\.com\r$/m);

  // Every base64 part, decoded, by its headers.
  const parts = eml
    .split(/\r\n--(?:mixed|alternative)-[\w-]+(?:--)?\r\n/)
    .map((part) => part.split('\r\n\r\n'))
    .filter(([headers]) => /Content-Transfer-Encoding: base64/.test(headers || ''))
    .map(([headers, body]) => ({ headers, body: Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8') }));
  const text = parts.find((part) => /text\/plain; charset=utf-8\r?$/m.test(part.headers)).body;
  const html = parts.find((part) => /text\/html/.test(part.headers)).body;
  assert.match(text, /^Hi @derived,$/m);
  assert.match(text, /recovery kit for @derived, @certified\./);
  assert.match(text, /closes on 1 March 2027\./);
  assert.doesNotMatch(text + html, /\{\{/);
  assert.match(html, /recovery kit for @derived, @certified\./);

  const kits = parts.filter((part) => /Content-Disposition: attachment/.test(part.headers));
  assert.deepEqual(
    kits.map((kit) => /filename="([^"]+)"/.exec(kit.headers)[1]),
    ['odysee-recovery-kit-derived.txt', 'odysee-recovery-kit-certified.txt'],
    'a kit for each channel whose key the wallet holds, and none for a claim it does not'
  );
  assert.match(kits[0].body, new RegExp(`^0x${derivedKey.toString('hex')}$`, 'm'));
  assert.match(kits[0].body, new RegExp(claims.derived.claimId));
  assert.match(kits[1].body, new RegExp(`^0x${certificateKey.toString('hex')}$`, 'm'));
  assert.doesNotMatch(eml, new RegExp(strangerKey.toString('hex')));

  // An existing file is never overwritten; a header cannot be injected.
  await assert.rejects(tool([...args, '--password-env', 'KIT_PASSWORD'], { KIT_PASSWORD: 's3cret' }), /EEXIST/);
  await assert.rejects(tool([...args.slice(0, -4), '--to', 'a@b.c\nBcc: x@y.z', '--out', out]), /plain email/);

  // A wallet that holds none of the channels named writes nothing.
  const other = path.join(dir, 'other.b64');
  await writeFile(other, packWallet('', walletDict({ certificates: [randomPrivateKey()] })));
  const none = path.join(dir, 'none');
  await assert.rejects(
    tool(['--wallet', other, '--node', node, ...claimArgs, '--to', 'u@example.com', '--out', none]),
    /no key/
  );
  await assert.rejects(readdir(none));
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true });
}

console.log('recovery kit email tests passed');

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
