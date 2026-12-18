// A local stand-in for the two legacy calls of the migration
// (`ui/util/legacyWallet.ts`): the hosted wallet (`sync/get`) and the SDK
// proxy's `channel_list`, with the services' envelopes and CORS for one page
// origin. Both answer only the fixture's session token, sent as the page
// sends it: in the form body, or the `X-Lbry-Auth-Token` header.
//
//   node tests/scripts/legacy-standin.mjs fixture <file> [--password <test password>]
//     Writes a fixture of fresh test keys: an account whose channel keys are
//     `m/2/0` and `m/2/1` of its key, and one older channel held as a
//     certificate PEM; each channel's claim transaction (`@legacy-second`'s
//     with a thumbnail on spee.ch, which the browser test serves); the
//     encrypted wallet; the session token. Test keys only.
//
//   node tests/scripts/legacy-standin.mjs serve <file> --port <19600-19699> --origin <page origin>
//
// The page reaches it through its build-time `LBRY_API_URL` and `LBRY_WEB_API`
// (both `http://127.0.0.1:<port>`); the node serves the claims
// (`scripts/legacy-node.sh`).
import crypto from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { parseArgs } from 'node:util';

import {
  channelClaimTransaction,
  childKey,
  masterKey,
  packWallet,
  publicKey,
  randomPrivateKey,
  walletDict,
} from './legacy-wallet-fixture.mjs';

const NO_WALLET = 'no wallet found for this user';
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    password: { type: 'string', default: '' },
    port: { type: 'string' },
    origin: { type: 'string' },
    'no-wallet': { type: 'boolean' },
  },
});
const [command, file] = positionals;

if (command === 'fixture' && file) {
  await writeFile(file, JSON.stringify(makeFixture(values.password), null, 2) + '\n', { mode: 0o600 });
  console.log(`Wrote ${file}`);
} else if (command === 'serve' && file) {
  await serve(JSON.parse(await readFile(file, 'utf8')), values);
} else {
  console.error('usage: legacy-standin.mjs fixture <file> [--password p] | serve <file> --port N --origin URL');
  process.exit(1);
}

function makeFixture(password) {
  const root = masterKey(crypto.randomBytes(64));
  const branch = childKey(root, 2);
  const certificateKey = randomPrivateKey();
  const channels = [
    { name: '@legacy-main', key: childKey(branch, 0).key, title: 'Legacy main' },
    {
      name: '@legacy-second',
      key: childKey(branch, 1).key,
      title: 'Legacy second',
      thumbnail: 'https://spee.ch/legacy-second.png',
    },
    { name: '@legacy-old', key: certificateKey, title: 'Legacy old' },
  ];
  return {
    token: crypto.randomBytes(24).toString('base64url'),
    password,
    wallet: packWallet(password, walletDict({ root, certificates: [certificateKey] })),
    claims: channels.map(({ name, key, title, thumbnail }) => {
      const claim = channelClaimTransaction(name, publicKey(key), { title, thumbnail });
      return {
        name,
        title,
        thumbnail,
        claim_id: claim.claimId,
        txid: claim.txid,
        raw: claim.raw.toString('hex'),
        public_key: publicKey(key).toString('hex'),
        private_key: key.toString('hex'),
      };
    }),
  };
}

async function serve(fixture, { port, origin, 'no-wallet': noWallet }) {
  if (!/^196\d\d$/.test(port || '')) throw new Error('--port must be in 19600-19699');
  const page = new URL(origin || '').origin;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://standin');
    const reply = (status, body) => {
      response.writeHead(status, {
        'Access-Control-Allow-Origin': page,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Lbry-Auth-Token',
        'Content-Type': 'application/json',
        Vary: 'Origin',
      });
      response.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (request.method === 'OPTIONS') return reply(204);
    const body = await new Promise((resolve) => {
      const chunks = [];
      request.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    console.log(`${request.method} ${url.pathname}${url.search} from ${request.headers.origin || '-'}`);
    if (request.method !== 'POST' || url.searchParams.has('auth_token')) return reply(400, envelope('bad request'));

    // `Lbryio.call('sync', 'get', { hash }, 'post')`: form body, `auth_token`.
    if (url.pathname === '/sync/get') {
      const form = new URLSearchParams(body);
      if (form.get('auth_token') !== fixture.token) return reply(401, envelope('could not authenticate user'));
      if (!/^[0-9a-f]{64}$/.test(form.get('hash') || '')) return reply(400, envelope('hash is required'));
      if (noWallet) return reply(404, envelope(NO_WALLET));
      const hash = crypto.createHash('sha256').update(fixture.wallet).digest('hex');
      return reply(200, { success: true, error: null, data: { hash, data: fixture.wallet, changed: true } });
    }

    // `Lbry.channel_list` through the SDK proxy: JSON-RPC, token in a header.
    if (url.pathname === '/api/v1/proxy' && url.searchParams.get('m') === 'channel_list') {
      const rpc = JSON.parse(body || '{}');
      if (request.headers['x-lbry-auth-token'] !== fixture.token) {
        return reply(200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32500, message: 'authentication required' } });
      }
      const items = fixture.claims.map((claim) => ({
        claim_id: claim.claim_id,
        name: claim.name,
        value_type: 'channel',
        value: { public_key: claim.public_key, title: claim.name },
        has_signing_key: true,
      }));
      return reply(200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: { items, page: 1, page_size: items.length, total_items: items.length, total_pages: 1 },
      });
    }
    return reply(404, envelope('not found'));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(Number(port), '127.0.0.1', resolve));
  console.log(`Legacy stand-in on http://127.0.0.1:${port} for ${page}`);
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function envelope(error) {
  return { success: false, error, data: null };
}
