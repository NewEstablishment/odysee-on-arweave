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

export const DEFAULT_THRESHOLD_BYTES = 100 * 1024;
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

// Turbo takes a raw ANS-104 item at /v1/tx. Any other value is a HyperBEAM
// node origin, whose ~bundler@1.0 device takes the same bytes.
const TURBO = {
  name: 'turbo',
  uploadUrl: 'https://upload.ardrive.io/v1/tx',
  contentType: 'application/octet-stream',
  infoUrl: 'https://upload.ardrive.io/',
  priceUrl: 'https://payment.ardrive.io/v1/price/bytes',
  ratesUrl: 'https://payment.ardrive.io/v1/rates',
  balanceUrl: 'https://payment.ardrive.io/v1/balance',
};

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
  if (!value || value === TURBO.name) return TURBO;
  const origin = String(value).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(origin)) throw new Error(`Unknown bundler: ${value}`);
  return { name: origin, uploadUrl: `${origin}/~bundler@1.0/tx`, contentType: 'application/ans104' };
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

async function getJson(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
}

// Read-only: what the bundler says about free uploads and what it would
// charge. Its price for a byte count covers one item, so every further item
// adds the per-item fee. A HyperBEAM bundler exposes neither, so its quote is
// empty.
export async function quoteBundler(bundler, groups, fetchImpl = globalThis.fetch) {
  if (!bundler.priceUrl) return {};

  const info = await getJson(bundler.infoUrl, fetchImpl);
  const rates = await getJson(bundler.ratesUrl, fetchImpl);
  const usdPerWinc = Number(rates.fiat?.usd) / Number(rates.winc);
  const itemFee = BigInt(rates.perDataItemFeeWinc ?? 0);
  const prices = {};
  for (const [label, { bytes, items }] of Object.entries(groups)) {
    const forBytes = bytes ? BigInt((await getJson(`${bundler.priceUrl}/${bytes}`, fetchImpl)).winc) : 0n;
    const winc = String(forBytes + itemFee * BigInt(Math.max(items - 1, 0)));
    prices[label] = { bytes, items, winc, usd: Number(winc) * usdPerWinc };
  }

  return {
    freeUploadLimitBytes: info.freeUploadLimitBytes,
    freeTier: info.freeTier,
    perDataItemFeeWinc: rates.perDataItemFeeWinc,
    prices,
  };
}

// What the signer holds at the bundler. Turbo charges its own credits, not
// AR, and answers 404 for an address that has never held any.
async function bundlerBalance(bundler, address, fetchImpl) {
  const response = await fetchImpl(`${bundler.balanceUrl}?address=${address}`, {
    headers: { accept: 'application/json' },
  });
  if (response.status === 404) return 0n;
  if (!response.ok) throw new Error(`${bundler.balanceUrl} returned ${response.status}`);
  const balance = await response.json();
  return BigInt(balance.effectiveBalance ?? balance.winc);
}

async function uploadDataItem(bundler, item, fetchImpl) {
  const maxAttempts = 4;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(bundler.uploadUrl, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': bundler.contentType },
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

    await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** (attempt - 1)));
  }

  throw lastError;
}

export async function publishArweaveManifest({
  directory,
  jwk,
  bundler = TURBO,
  excludes = DEFAULT_EXCLUDES,
  thresholdBytes = DEFAULT_THRESHOLD_BYTES,
  dryRun = false,
  confirmUpload = false,
  concurrency = 1,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
}) {
  if (dryRun === confirmUpload) throw new Error('Pass exactly one of --dry-run or --confirm-upload');
  if (!jwk && !dryRun) throw new Error('An upload needs --wallet <jwk file>');

  const ephemeral = !jwk;
  const wallet = jwk || generateWallet();
  const signed = await signStaticManifest({ directory, jwk: wallet, excludes });
  const all = [...signed.items, signed.manifestItem];
  const overThreshold = all.filter((item) => item.raw.length > thresholdBytes);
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
    thresholdBytes,
    overThresholdCount: overThreshold.length,
    overThresholdBytes: sum(overThreshold),
    largest: [...all]
      .sort((left, right) => right.raw.length - left.raw.length)
      .slice(0, 15)
      .map((item) => ({ path: item.path, contentType: item.contentType, itemBytes: item.raw.length })),
    id: signed.manifestItem.id,
    manifest: signed.manifest,
  };

  report.quote = await quoteBundler(
    bundler,
    {
      total: { bytes: report.itemBytes, items: all.length },
      overThreshold: { bytes: report.overThresholdBytes, items: overThreshold.length },
    },
    fetchImpl
  );
  if (dryRun) return report;

  // An upload that stops part-way leaves permanent items that no manifest
  // names. Refuse before the first write unless the signer can pay for every
  // item, without counting on the bundler's free tier.
  if (bundler.balanceUrl) {
    const { winc, usd } = report.quote.prices.total;
    const held = await bundlerBalance(bundler, report.signer, fetchImpl);
    if (held < BigInt(winc)) {
      throw new Error(
        `${report.signer} holds ${held} winc at ${bundler.name}; this upload can cost ${winc} winc ` +
          `(~$${usd.toFixed(4)}). Nothing was uploaded.`
      );
    }
  }

  // Largest first: what the bundler charges for goes before what it takes
  // for free, so a refusal comes before the bulk of the files is permanent.
  const queue = [...signed.items].sort((left, right) => right.raw.length - left.raw.length);
  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, queue.length));
  let nextIndex = 0;
  let completed = 0;

  async function uploadNext() {
    while (nextIndex < queue.length) {
      const item = queue[nextIndex++];
      await uploadDataItem(bundler, item, fetchImpl);
      completed += 1;
      onProgress({ completed, total: signed.items.length, path: item.path, id: item.id });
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
    `Bytes: ${report.dataBytes} of file data, ${report.itemBytes} as signed ANS-104 items`,
    `Items over ${report.thresholdBytes} bytes: ${report.overThresholdCount} (${report.overThresholdBytes} bytes)`,
    'Largest items:',
    ...report.largest.map((item) => `  ${String(item.itemBytes).padStart(9)}  ${item.path}  [${item.contentType}]`),
  ];

  if (report.quote?.prices) {
    const price = ({ bytes, items, winc, usd }) =>
      `${winc} winc (~$${usd.toFixed(4)}) for ${bytes} bytes in ${items} items`;
    lines.push(
      `Bundler free tier: ${JSON.stringify(report.quote.freeTier ?? { maxItemBytes: report.quote.freeUploadLimitBytes })}`,
      `Price, every item: ${price(report.quote.prices.total)}`,
      `Price, items over ${report.thresholdBytes} bytes: ${price(report.quote.prices.overThreshold)}`,
      `Per-item fee: ${report.quote.perDataItemFeeWinc ?? 'not reported'} winc`
    );
  } else if (report.dryRun) {
    lines.push('Price: this bundler exposes no price endpoint.');
  }

  lines.push(
    report.dryRun
      ? `Manifest ID (this signing only; signatures are randomized): ${report.id}`
      : `Manifest ID: ${report.id}\nManifest URL: ${report.bundler === TURBO.name ? 'https://arweave.net' : report.bundler}/${report.id}/`
  );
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
        '         [--dir web/dist/public] [--bundler turbo|<HyperBEAM node origin>] [--exclude <regex>]...\n' +
        '         [--include-source-maps] [--threshold 102400] [--concurrency 1]\n' +
        '--dry-run signs every item and prints sizes and a price quote; it uploads nothing.\n' +
        '--confirm-upload uploads, permanently, and needs --wallet. There is no default wallet.\n' +
        'Turbo charges its own credits, not AR: an upload is refused before the first write\n' +
        'unless the wallet holds enough of them for every item.\n'
    );
    return;
  }

  const walletPath = argumentValue(args, '--wallet', '');
  let lastReported = 0;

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
    thresholdBytes: Number(argumentValue(args, '--threshold', String(DEFAULT_THRESHOLD_BYTES))),
    dryRun: args.includes('--dry-run'),
    confirmUpload: args.includes('--confirm-upload'),
    concurrency: Number(argumentValue(args, '--concurrency', '1')),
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
