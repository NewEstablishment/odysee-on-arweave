import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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
// The bundler meters each signer against an allowance that recharges with
// time. up.arweave.net recharges a spent one in an hour.
export const DEFAULT_FUNDS_WAIT_MINUTES = 60;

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

export async function signDataItem(jwk, data, contentType) {
  const signer = new ArweaveSigner(jwk);
  const item = createData(data, signer, { tags: [{ name: 'Content-Type', value: contentType }] });
  await item.sign(signer);
  return { id: await item.id, raw: item.getRaw() };
}

export async function signStaticManifest({ directory, jwk, excludes = DEFAULT_EXCLUDES }) {
  const patterns = excludes.map((pattern) => new RegExp(pattern));
  const files = await validateStaticBuild(directory);
  const included = files.filter((file) => !patterns.some((pattern) => pattern.test(file.path)));
  const items = [];

  for (const file of included) {
    const data = await fs.readFile(file.absolutePath);
    const contentType = arweaveContentTypeForPath(file.path);
    items.push({
      path: file.path,
      contentType,
      dataBytes: data.length,
      ...(await signDataItem(jwk, data, contentType)),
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function uploadDataItem(bundler, item, fetchImpl, funds) {
  const maxAttempts = 6;
  let lastError;
  let fundsDeadline;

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
      // 402: the signer's allowance at the bundler is spent. It recharges, so
      // wait for it rather than stop with part of the bundle permanent and no
      // manifest naming it.
      if (response.status === 402) {
        fundsDeadline ??= Date.now() + funds.waitMs;
        if (Date.now() >= fundsDeadline) throw lastError;
        funds.onWait({ path: item.path });
        await sleep(funds.retryMs);
        attempt -= 1;
        continue;
      }
      const retryableStatus = [408, 425, 429].includes(response.status) || response.status >= 500;
      if (!retryableStatus || attempt === maxAttempts) throw lastError;
    }

    await sleep(500 * 2 ** (attempt - 1));
  }

  throw lastError;
}

export async function publishArweaveManifest({
  directory,
  jwk,
  bundler = resolveBundler(),
  excludes = DEFAULT_EXCLUDES,
  dryRun = false,
  confirmUpload = false,
  concurrency = 1,
  fundsWaitMs = DEFAULT_FUNDS_WAIT_MINUTES * 60_000,
  fundsRetryMs = 30_000,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
  onFundsWait = () => {},
}) {
  if (dryRun === confirmUpload) throw new Error('Pass exactly one of --dry-run or --confirm-upload');
  if (!jwk && !dryRun) throw new Error('An upload needs --wallet <jwk file>');

  const ephemeral = !jwk;
  const wallet = jwk || generateWallet();
  const signed = await signStaticManifest({ directory, jwk: wallet, excludes });
  const all = [...signed.items, signed.manifestItem];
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
    dataBytes: sum(all, 'dataBytes'),
    itemBytes: sum(all),
    largest: [...all]
      .sort((left, right) => right.raw.length - left.raw.length)
      .slice(0, 15)
      .map((item) => ({ path: item.path, contentType: item.contentType, itemBytes: item.raw.length })),
    id: signed.manifestItem.id,
    manifest: signed.manifest,
  };

  if (dryRun) return report;

  // Largest first: a bundler that refuses an item for its size then refuses
  // before the bulk of the files is permanent.
  const queue = [...signed.items].sort((left, right) => right.raw.length - left.raw.length);
  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, queue.length));
  const funds = { waitMs: fundsWaitMs, retryMs: fundsRetryMs, onWait: onFundsWait };
  let nextIndex = 0;
  let completed = 0;

  async function uploadNext() {
    while (nextIndex < queue.length) {
      const item = queue[nextIndex++];
      await uploadDataItem(bundler, item, fetchImpl, funds);
      completed += 1;
      onProgress({ completed, total: signed.items.length, path: item.path, id: item.id });
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => uploadNext()));
  await uploadDataItem(bundler, signed.manifestItem, fetchImpl, funds);
  return report;
}

export function formatReport(report) {
  const lines = [
    report.dryRun ? 'DRY RUN: nothing was uploaded.' : 'Uploaded.',
    `Bundler: ${report.bundler} (${report.uploadUrl})`,
    `Signer: ${report.signer}${report.ephemeralSigner ? ' (throwaway key, generated for this dry run)' : ''}`,
    `Items: ${report.itemCount} (${report.fileCount} files + the path manifest; ${report.excludedCount} files excluded)`,
    `Bytes: ${report.dataBytes} of file data, ${report.itemBytes} as signed ANS-104 items`,
    'Largest items:',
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
      'Usage: node build/arweave-manifest.mjs (--dry-run | --confirm-upload) [--wallet <jwk file>]\n' +
        `         [--dir web/dist/public] [--bundler ${DEFAULT_BUNDLER}] [--exclude <regex>]...\n` +
        `         [--include-source-maps] [--concurrency 1] [--wait-for-funds ${DEFAULT_FUNDS_WAIT_MINUTES}]\n` +
        '--dry-run signs every item and prints sizes; it uploads nothing.\n' +
        '--confirm-upload uploads, permanently, and needs --wallet. There is no default wallet.\n' +
        'The bundler is a HyperBEAM node: items go to its ~bundler@1.0/tx.\n' +
        '--wait-for-funds is how many minutes to wait, per item, for the bundler to recharge\n' +
        "the signer's allowance when it answers 402.\n"
    );
    return;
  }

  const walletPath = argumentValue(args, '--wallet', '');
  let lastReported = 0;
  let waitingFor;

  const report = await publishArweaveManifest({
    directory: path.resolve(argumentValue(args, '--dir', 'web/dist/public')),
    jwk: walletPath ? JSON.parse(await fs.readFile(path.resolve(walletPath), 'utf8')) : undefined,
    bundler: resolveBundler(argumentValue(args, '--bundler', '')),
    excludes: [
      ...DEFAULT_EXCLUDES.filter(
        (pattern) => pattern !== SOURCE_MAP_EXCLUDE || !args.includes('--include-source-maps')
      ),
      ...argumentValues(args, '--exclude'),
    ],
    dryRun: args.includes('--dry-run'),
    confirmUpload: args.includes('--confirm-upload'),
    concurrency: Number(argumentValue(args, '--concurrency', '1')),
    fundsWaitMs: Number(argumentValue(args, '--wait-for-funds', String(DEFAULT_FUNDS_WAIT_MINUTES))) * 60_000,
    onProgress({ completed, total }) {
      if (completed === total || completed - lastReported >= 25) {
        lastReported = completed;
        process.stderr.write(`Uploaded ${completed}/${total} files\n`);
      }
    },
    onFundsWait({ path: waiting }) {
      if (waiting === waitingFor) return;
      waitingFor = waiting;
      process.stderr.write(
        `The bundler's allowance for this signer is spent; waiting for it to recharge (${waiting})\n`
      );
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
