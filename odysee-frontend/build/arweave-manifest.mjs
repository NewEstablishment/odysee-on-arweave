import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { ArweaveSigner, createData } from 'warp-arbundles';

import {
  MANIFEST_CONTENT_TYPE,
  argumentValue,
  contentTypeForPath,
  createPathManifest,
  validateStaticBuild,
} from './static-manifest.mjs';

// Not loaded by the static app: source maps, the Koa and Electron shells, the
// push service worker (needs an origin-root /sw.js), Electron tray icons and
// the Chromecast receiver assets the Koa server hands out.
export const SOURCE_MAP_EXCLUDE = '\\.map$';
export const DEFAULT_EXCLUDES = [
  SOURCE_MAP_EXCLUDE,
  '^index-web\\.html$',
  '^index-electron\\.html$',
  '^sw\\.js$',
  '^img/tray/',
  '^cast/',
];

// A bundler is a HyperBEAM node. Its ~bundler@1.0 device takes a signed
// ANS-104 item, serves it at once, and writes it to Arweave in one of its own
// bundles, at its operator's expense.
export const DEFAULT_BUNDLER = 'https://up.arweave.net';

// The node publisher stores JSON opaquely because its /id write parses JSON
// bodies. A data item carries the type as a tag, so Arweave gets the real one.
const ARWEAVE_CONTENT_TYPES = new Map([
  ['.json', 'application/json'],
  ['.map', 'application/json'],
  ['.webmanifest', 'application/manifest+json'],
]);

export function arweaveContentTypeForPath(filePath) {
  return ARWEAVE_CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) || contentTypeForPath(filePath);
}

export function resolveBundler(value) {
  const origin = String(value || DEFAULT_BUNDLER).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(origin)) throw new Error(`Unknown bundler: ${value}`);
  return { name: origin, uploadUrl: `${origin}/~bundler@1.0/tx` };
}

export function walletAddress(jwk) {
  return crypto.createHash('sha256').update(Buffer.from(jwk.n, 'base64url')).digest('base64url');
}

export function generateWallet() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 4096, publicExponent: 65537 });
  return privateKey.export({ format: 'jwk' });
}

export async function signDataItem(jwk, data, contentType, tags = []) {
  const signer = new ArweaveSigner(jwk);
  const item = createData(data, signer, { tags: [{ name: 'Content-Type', value: contentType }, ...tags] });
  await item.sign(signer);
  return { id: await item.id, raw: item.getRaw() };
}

// Sign the plan first. Its immutable ID is an input to the Lua program,
// so a change to either item also changes the script ID.
export async function signHomepage(jwk) {
  const plan = gunzipSync(await fs.readFile(new URL('../homepage/homepage-plan.json.gz', import.meta.url)));
  const lua = await fs.readFile(new URL('../homepage/homepage.lua', import.meta.url));
  const planItem = await signDataItem(jwk, plan, 'application/json', [
    { name: 'schema', value: 'odysee-homepage-plan@1.0' },
    { name: 'type', value: 'homepage-plan' },
  ]);
  const scriptItem = await signDataItem(jwk, lua, 'application/lua', [
    { name: 'plan', value: planItem.id },
    { name: 'category-pool-size', value: '12' },
  ]);
  return [
    { path: 'homepage-plan.json', ...planItem },
    { path: 'homepage.lua', ...scriptItem },
  ];
}

// The signer's items that Arweave already holds, as the bundler's index lists
// them. An item not yet in a block is left out.
export async function signerItems({ bundler = resolveBundler(), address, fetchImpl = globalThis.fetch }) {
  const items = [];
  let after = '';

  for (;;) {
    const query = `{ transactions(owners: ["${address}"], first: 100${after}) { pageInfo { hasNextPage } edges { cursor node { id data { size } block { height } tags { name value } } } } }`;
    const response = await fetchImpl(`${bundler.name}/graphql`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) throw new Error(`${bundler.name}/graphql returned ${response.status}`);
    const { edges, pageInfo } = (await response.json()).data.transactions;

    for (const { node } of edges) {
      if (!node.block) continue;
      items.push({
        id: node.id,
        size: Number(node.data.size),
        contentType: node.tags.find((tag) => tag.name === 'Content-Type')?.value,
      });
    }
    if (!pageInfo.hasNextPage || !edges.length) return items;
    after = `, after: "${edges.at(-1).cursor}"`;
  }
}

// Finds, for a file, an item among `known` with the same content type and
// bytes. The bytes are read back from the bundler and compared, so a file
// keeps an earlier item only when that item serves exactly this file.
function reuseKnownItems(bundler, known, fetchImpl) {
  // The bundler limits how fast one client may ask, so a refused read waits.
  async function readItem(id) {
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetchImpl(`${bundler.name}/${id}`);
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      if (response.status === 404) return undefined;
      if (attempt === 6) throw new Error(`${bundler.name}/${id} returned ${response.status}`);
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }

  return async ({ data, contentType }) => {
    for (const item of known) {
      if (item.size !== data.length || item.contentType !== contentType) continue;
      if ((await readItem(item.id))?.equals(data)) return item.id;
    }
    return undefined;
  };
}

export async function signStaticManifest({ directory, jwk, excludes = DEFAULT_EXCLUDES, reuse = () => undefined }) {
  const patterns = excludes.map((pattern) => new RegExp(pattern));
  const files = await validateStaticBuild(directory);
  const included = files.filter((file) => !patterns.some((pattern) => pattern.test(file.path)));
  const items = [];

  for (const file of included) {
    const data = await fs.readFile(file.absolutePath);
    const contentType = arweaveContentTypeForPath(file.path);
    const reusedId = await reuse({ data, contentType });
    items.push({
      path: file.path,
      contentType,
      dataBytes: data.length,
      ...(reusedId ? { id: reusedId, reused: true } : await signDataItem(jwk, data, contentType)),
    });
  }

  const manifest = createPathManifest(new Map(items.map((item) => [item.path, item.id])));
  const data = Buffer.from(JSON.stringify(manifest));
  const manifestItem = {
    path: '(path manifest)',
    contentType: MANIFEST_CONTENT_TYPE,
    dataBytes: data.length,
    ...(await signDataItem(jwk, data, MANIFEST_CONTENT_TYPE)),
  };

  return { items, manifest, manifestItem, excludedCount: files.length - included.length };
}

// What the signer holds at the bundler, when its node keeps a p4 ledger:
// the allowance its uploads are charged against. A node without one answers
// with an error.
export async function bundlerBalance({ bundler = resolveBundler(), jwk, fetchImpl = globalThis.fetch }) {
  const request = await signDataItem(jwk, Buffer.from('balance'), 'text/plain');
  const response = await fetchImpl(`${bundler.name}/~p4@1.0/balance`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/ans104' },
    body: request.raw,
  });
  if (!response.ok) return undefined;
  const balance = Number((await response.json()).body);
  return Number.isFinite(balance) ? balance : undefined;
}

// A 402 is not retried. The bundler runs a request before it charges for it,
// and a charge the allowance cannot cover still empties it, so a retry only
// keeps the allowance from recharging.
async function uploadDataItem(bundler, item, fetchImpl) {
  const maxAttempts = 6;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(bundler.uploadUrl, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/ans104' },
        body: item.raw,
      });
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) throw error;
    }

    if (response) {
      const body = await response.text();
      if (response.ok) {
        const id = JSON.parse(body).id;
        if (id !== item.id) throw new Error(`Bundler stored ${item.path} as ${id}, expected ${item.id}`);
        return;
      }
      lastError = new Error(`Bundler returned ${response.status} for ${item.path}: ${body.slice(0, 500)}`);
      const retryableStatus = [408, 425, 429].includes(response.status) || response.status >= 500;
      if (!retryableStatus || attempt === maxAttempts) throw lastError;
    }

    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
  }

  throw lastError;
}

function checkPublishOptions(jwk, dryRun, confirmUpload) {
  if (dryRun === confirmUpload) throw new Error('Pass exactly one of --dry-run or --confirm-upload');
  if (!jwk && !dryRun) throw new Error('An upload needs --wallet <jwk file>');
}

export async function publishArweaveManifest({
  directory,
  jwk,
  bundler = resolveBundler(),
  excludes = DEFAULT_EXCLUDES,
  dryRun = false,
  confirmUpload = false,
  concurrency = 1,
  reuse = false,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
}) {
  checkPublishOptions(jwk, dryRun, confirmUpload);
  if (!jwk && reuse) throw new Error('--reuse needs --wallet <jwk file>');

  const ephemeral = !jwk;
  const wallet = jwk || generateWallet();
  const known = reuse ? await signerItems({ bundler, address: walletAddress(wallet), fetchImpl }) : [];
  const signed = await signStaticManifest({
    directory,
    jwk: wallet,
    excludes,
    reuse: reuse ? reuseKnownItems(bundler, known, fetchImpl) : undefined,
  });
  const all = [...signed.items, signed.manifestItem];
  const uploads = all.filter((item) => !item.reused);
  const sum = (items, key) => items.reduce((total, item) => total + (key ? item[key] : item.raw.length), 0);

  const report = {
    dryRun,
    bundler: bundler.name,
    uploadUrl: bundler.uploadUrl,
    signer: walletAddress(wallet),
    ephemeralSigner: ephemeral,
    itemCount: all.length,
    fileCount: signed.items.length,
    excludedCount: signed.excludedCount,
    reusedCount: all.length - uploads.length,
    dataBytes: sum(all, 'dataBytes'),
    itemBytes: sum(uploads),
    largest: [...uploads]
      .sort((left, right) => right.raw.length - left.raw.length)
      .slice(0, 15)
      .map((item) => ({ path: item.path, contentType: item.contentType, itemBytes: item.raw.length })),
    id: signed.manifestItem.id,
    manifest: signed.manifest,
  };

  if (dryRun) return report;

  // Largest first: a bundler that refuses an item for its size then refuses
  // before the bulk of the files is permanent.
  const queue = signed.items.filter((item) => !item.reused).sort((left, right) => right.raw.length - left.raw.length);
  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, queue.length));
  let nextIndex = 0;
  let completed = 0;

  async function uploadNext() {
    while (nextIndex < queue.length) {
      const item = queue[nextIndex++];
      await uploadDataItem(bundler, item, fetchImpl);
      completed += 1;
      onProgress({ completed, total: queue.length, path: item.path, id: item.id });
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => uploadNext()));
  await uploadDataItem(bundler, signed.manifestItem, fetchImpl);
  return report;
}

export function formatReport(report) {
  const lines = [
    report.dryRun ? 'DRY RUN: nothing was uploaded.' : 'Uploaded.',
    `Bundler: ${report.bundler} (${report.uploadUrl})`,
    `Signer: ${report.signer}${report.ephemeralSigner ? ' (throwaway key, generated for this dry run)' : ''}`,
    `Items: ${report.itemCount} (${report.fileCount} files + the path manifest; ${report.excludedCount} files excluded)`,
    ...(report.reusedCount ? [`Reused: ${report.reusedCount} files keep items the signer already has on Arweave`] : []),
    `Bytes: ${report.dataBytes} of file data, ${report.itemBytes} to upload as signed ANS-104 items`,
    'Largest items to upload:',
    ...report.largest.map((item) => `  ${String(item.itemBytes).padStart(9)}  ${item.path}  [${item.contentType}]`),
    report.dryRun
      ? `Manifest ID (this signing only; signatures are randomized): ${report.id}`
      : `Manifest ID: ${report.id}\n` +
        `At the bundler now: ${report.bundler}/${report.id}/\n` +
        `On Arweave once the bundler's bundle is mined: https://arweave.net/${report.id}/`,
  ];
  return `${lines.join('\n')}\n`;
}

function argumentValues(args, name) {
  return args.flatMap((argument, index) =>
    argument === name ? [args[index + 1]] : argument.startsWith(`${name}=`) ? [argument.slice(name.length + 1)] : []
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    process.stdout.write(
      'Usage: node build/arweave-manifest.mjs (--dry-run | --confirm-upload | --balance) [--wallet <jwk file>]\n' +
        `         [--dir web/dist/public] [--bundler ${DEFAULT_BUNDLER}] [--exclude <regex>]...\n` +
        '         [--include-source-maps] [--concurrency 1] [--reuse]\n' +
        '--homepage signs the plan and Lua only and prints the two build inputs.\n' +
        '--dry-run signs every item and prints sizes; it uploads nothing.\n' +
        '--confirm-upload uploads, permanently, and needs --wallet. There is no default wallet.\n' +
        'The bundler is a HyperBEAM node: items go to its ~bundler@1.0/tx.\n' +
        "--balance prints the wallet's allowance at the bundler and uploads nothing.\n" +
        '--reuse keeps, for each file, an item the wallet already has on Arweave with the same\n' +
        'bytes, and uploads only the rest. It needs --wallet.\n'
    );
    return;
  }

  const walletPath = argumentValue(args, '--wallet', '');
  const jwk = walletPath ? JSON.parse(await fs.readFile(path.resolve(walletPath), 'utf8')) : undefined;
  const bundler = resolveBundler(argumentValue(args, '--bundler', ''));
  let lastReported = 0;

  if (args.includes('--balance')) {
    if (!jwk) throw new Error('--balance needs --wallet <jwk file>');
    const balance = await bundlerBalance({ bundler, jwk });
    process.stdout.write(
      balance === undefined
        ? `${bundler.name} reports no balance for ${walletAddress(jwk)}: it keeps no ledger.\n`
        : `${walletAddress(jwk)} holds ${balance} units at ${bundler.name}\n`
    );
    return;
  }

  if (args.includes('--homepage')) {
    const dryRun = args.includes('--dry-run');
    checkPublishOptions(jwk, dryRun, args.includes('--confirm-upload'));
    const [plan, script] = await signHomepage(jwk || generateWallet());
    for (const item of [plan, script]) {
      process.stderr.write(`${item.path}: ${item.raw.length} bytes\n`);
      if (!dryRun) await uploadDataItem(bundler, item, globalThis.fetch);
    }
    if (dryRun) process.stderr.write('DRY RUN: nothing was uploaded. IDs apply only to this signing.\n');
    process.stdout.write(`HOMEPAGE_SCRIPT_ID=${script.id}\nHOMEPAGE_PLAN_ID=${plan.id}\n`);
    return;
  }

  const report = await publishArweaveManifest({
    directory: path.resolve(argumentValue(args, '--dir', 'web/dist/public')),
    jwk,
    bundler,
    excludes: [
      ...DEFAULT_EXCLUDES.filter(
        (pattern) => pattern !== SOURCE_MAP_EXCLUDE || !args.includes('--include-source-maps')
      ),
      ...argumentValues(args, '--exclude'),
    ],
    dryRun: args.includes('--dry-run'),
    confirmUpload: args.includes('--confirm-upload'),
    concurrency: Number(argumentValue(args, '--concurrency', '1')),
    reuse: args.includes('--reuse'),
    onProgress({ completed, total }) {
      if (completed === total || completed - lastReported >= 25) {
        lastReported = completed;
        process.stderr.write(`Uploaded ${completed}/${total} files\n`);
      }
    },
  });

  process.stdout.write(formatReport(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message || error}\n`);
    process.exitCode = 1;
  });
}
