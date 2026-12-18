#!/usr/bin/env node
// Writes the "Welcome to new Odysee.com + your recovery kit" email for one
// user as an .eml file, with each channel's recovery kit attached. It never
// sends anything: an operator reviews the file and sends it with their own
// mail system. The kit is made exactly as the page makes it
// (`ui/util/recoveryKit.ts`), and only for keys whose channel claim, read
// from the node, holds them (`ui/util/legacyWallet.ts`).
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { fetchLegacyChannel } from '../ui/util/legacyChannels.ts';
import { legacyChannelKeys, openLegacyWallet } from '../ui/util/legacyWallet.ts';
import { recoveryKitFilename, recoveryKitText } from '../ui/util/recoveryKit.ts';

const SUBJECT = 'Welcome to new Odysee.com + your recovery kit';
const HELP = `Usage: node --experimental-strip-types tools/recovery-kit-email.mjs \\
  --wallet <file> --to <address> --node <url> --claim-id <id> [--claim-id <id> ...] \\
  --out <directory> [--password-file <file> | --password-env <VAR>] \\
  [--name <greeting name>] [--from <address>] [--shutdown-date <text>]

Writes <directory>/<to>.eml: the welcome email (docs/email/welcome-recovery-kit.*)
with a recovery kit attached for each channel whose key the wallet holds.

THIS SCRIPT NEVER SENDS EMAIL. It only writes a file (mode 0600, as it holds
private keys) for an operator to review and send.

  --wallet         The user's wallet-sync payload: the base64 \`data\` of sync/get.
  --password-file  A file holding the wallet password (trailing newline dropped).
  --password-env   An environment variable holding it. With neither, the
                   password is empty, as most Odysee wallets' is.
  --node           A HyperBEAM node that serves LBRY claims; each channel's
                   claim must hold the key the wallet has for it.
  --claim-id       A channel claim ID of the user (from the SDK's channel_list).
  --to             The user's email address.
  --name           The name to greet (default: the first channel's name).
  --from           The sender (default: Odysee <hello@odysee.com>).
  --shutdown-date  When the old wallet service closes (default: "a date we will
                   announce soon").`;

const { values } = parseArgs({
  options: {
    wallet: { type: 'string' },
    'password-file': { type: 'string' },
    'password-env': { type: 'string' },
    node: { type: 'string' },
    'claim-id': { type: 'string', multiple: true },
    to: { type: 'string' },
    out: { type: 'string' },
    name: { type: 'string' },
    from: { type: 'string', default: 'Odysee <hello@odysee.com>' },
    'shutdown-date': { type: 'string', default: 'a date we will announce soon' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
for (const required of ['wallet', 'node', 'claim-id', 'to', 'out']) {
  if (!values[required]) fail(`--${required} is required.`);
}
if (values['password-file'] && values['password-env']) fail('Give one password source.');
if (!/^[^\s@<>",]+@[^\s@<>",]+$/.test(values.to)) fail('--to must be one plain email address.');
if (/[\r\n]/.test(values.from)) fail('--from must be one line.');

const password = values['password-file']
  ? (await readFile(values['password-file'], 'utf8')).replace(/\r?\n$/, '')
  : values['password-env']
    ? (process.env[values['password-env']] ?? fail(`${values['password-env']} is not set.`))
    : '';
const node = values.node.replace(/\/+$/, '');
const wallet = await openLegacyWallet(await readFile(values.wallet, 'utf8'), [password]);
const keys = await legacyChannelKeys(wallet, values['claim-id'], (id) => fetchLegacyChannel(node, id));
if (!keys.length) fail('The wallet holds no key of the channels named: no email written.');

const accounts = keys.map((key) => ({
  name: key.name,
  address: key.address,
  claimId: key.claimId,
  key: { type: 'secp256k1', privateKeyHex: key.privateKeyHex },
}));
const fields = {
  name: values.name || accounts[0].name,
  channels: accounts.map((account) => account.name).join(', '),
  shutdown_date: values['shutdown-date'],
};
const templates = new URL('../docs/email/', import.meta.url);
const text = fill(await readFile(new URL('welcome-recovery-kit.md', templates), 'utf8'), fields, (value) => value);
const html = fill(await readFile(new URL('welcome-recovery-kit.html', templates), 'utf8'), fields, escapeHtml);

const made = new Date();
const domain = values.from.replace(/^.*@/, '').replace(/>.*$/, '');
const mixed = `mixed-${randomUUID()}`;
const alternative = `alternative-${randomUUID()}`;
const eml = [
  `From: ${values.from}`,
  `To: ${values.to}`,
  `Subject: ${SUBJECT}`,
  `Date: ${made.toUTCString()}`,
  `Message-ID: <${randomUUID()}@${domain}>`,
  'MIME-Version: 1.0',
  `Content-Type: multipart/mixed; boundary="${mixed}"`,
  '',
  `--${mixed}`,
  `Content-Type: multipart/alternative; boundary="${alternative}"`,
  '',
  `--${alternative}`,
  ...part('text/plain; charset=utf-8', text),
  `--${alternative}`,
  ...part('text/html; charset=utf-8', html),
  `--${alternative}--`,
  ...accounts.flatMap((account) => [
    `--${mixed}`,
    ...part(`text/plain; charset=utf-8; name="${recoveryKitFilename(account)}"`, recoveryKitText(account, made), [
      `Content-Disposition: attachment; filename="${recoveryKitFilename(account)}"`,
    ]),
  ]),
  `--${mixed}--`,
  '',
].join('\r\n');

await mkdir(values.out, { recursive: true, mode: 0o700 });
const file = path.join(values.out, `${values.to.replace(/[^A-Za-z0-9@._+-]/g, '_')}.eml`);
await writeFile(file, eml, { mode: 0o600, flag: 'wx' });
console.log(`Wrote ${file} (not sent): ${accounts.map((account) => account.name).join(', ')}`);

function part(type, body, headers = []) {
  const encoded =
    Buffer.from(body, 'utf8')
      .toString('base64')
      .match(/.{1,76}/g) || [];
  return [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', ...headers, '', ...encoded, ''];
}

function fill(template, fields, escape) {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => (key in fields ? escape(fields[key]) : match));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function fail(message) {
  console.error(`${message}\n\n${HELP}`);
  process.exit(1);
}
