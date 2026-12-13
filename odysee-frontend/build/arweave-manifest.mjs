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

// up.arweave.net, and the gateway it redirects a read to, answer 429 past 300
// requests a minute from one client. No two requests start closer than this:
// 240 a minute.
export const REQUEST_INTERVAL_MS = 250;
// A 402 is the signer's allowance spent. It refills with time: at
// up.arweave.net, 1.2 MB of uploads in five minutes and all of it in an hour.
export const FUNDS_WAIT_MS = 5 * 60_000;
// The longest a run waits in all before it stops.
export const MAX_WAIT_MS = 60 * 60_000;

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

async function signOrReuse(jwk, reuse, path, data, contentType, tags) {
  const reusedId = await reuse({ data, contentType, tags });
  return {
    path,
    contentType,
    dataBytes: data.length,
    ...(reusedId ? { id: reusedId, reused: true } : await signDataItem(jwk, data, contentType, tags)),
  };
}

// Resolve the plan first. Its immutable ID is a tag on the Lua item.
export async function signHomepage(jwk, reuse = () => undefined) {
  const plan = gunzipSync(await fs.readFile(new URL('../homepage/homepage-plan.json.gz', import.meta.url)));
  const { script, poolSize } = await import('./homepage.mjs');
  const planItem = await signOrReuse(jwk, reuse, 'homepage-plan.json', plan, 'application/json', [
    { name: 'schema', value: 'odysee-homepage-plan@1.0' },
    { name: 'type', value: 'homepage-plan' },
  ]);
  const scriptItem = await signOrReuse(jwk, reuse, 'homepage.lua', script, 'application/lua', [
    { name: 'plan', value: planItem.id },
    { name: 'category-pool-size', value: poolSize },
  ]);
  return [planItem, scriptItem];
}

// The signer's items as the bundler's index lists them, in an Arweave block
// yet or not. A bundler that keeps no index answers 404 and has none to list.
export async function signerItems({ bundler = resolveBundler(), address, fetchImpl = globalThis.fetch }) {
  const items = [];
  let after = '';

  for (;;) {
    const query = `{ transactions(owners: ["${address}"], first: 100${after}) { pageInfo { hasNextPage } edges { cursor node { id data { size } tags { name value } } } } }`;
    const response = await fetchImpl(`${bundler.name}/graphql`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (response.status === 404) return items;
    if (!response.ok) throw new Error(`${bundler.name}/graphql returned ${response.status}`);
    const { edges, pageInfo } = (await response.json()).data.transactions;

    for (const { node } of edges) {
      items.push({
        id: node.id,
        size: Number(node.data.size),
        tags: node.tags,
        contentType: node.tags.find((tag) => tag.name === 'Content-Type')?.value,
      });
    }
    if (!pageInfo.hasNextPage || !edges.length) return items;
    after = `, after: "${edges.at(-1).cursor}"`;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Retry-After is a number of seconds or an HTTP date. No seconds, or a date
// already past, is a second.
function retryAfterMs(response) {
  const value = response.headers.get('retry-after') || '';
  const ms = /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(ms, 1000);
}

// Every request of a run goes through one of these. Requests start in turn,
// `requestIntervalMs` apart, each hop of a redirected read included, so a run
// stays under the rate limit whatever it does. A wait holds every later
// request, and the waits of a run add up to `maxWaitMs` at most.
function bundlerClient({ fetchImpl, requestIntervalMs, fundsWaitMs, maxWaitMs, onWait }) {
  const maxAttempts = 6;
  let turn = Promise.resolve();
  let waitedMs = 0;

  async function wait(ms, reason) {
    if (waitedMs + ms > maxWaitMs) {
      throw new Error(`${reason}. Waiting ${ms / 1000} s more would pass the ${maxWaitMs / 1000} s a run waits in all`);
    }
    waitedMs += ms;
    onWait({ ms, reason });
    await (turn = turn.then(() => sleep(ms)));
  }

  // Sends a request until its answer is not one to wait out, and gives that
  // answer. 429 is the rate limit: the same request goes again after the wait
  // its Retry-After names, or a growing one. 402 is the allowance spent: the
  // request waits `fundsWaitMs`. A request that fails (no answer, 408, 425,
  // 5xx) waits a growing time. The bundler may have carried out a request it
  // answered 402 for or that failed, so `done` is asked before the request
  // goes again, and when it was carried out there is no answer to give. A
  // request goes six times at most, the rate limit's refusals apart. A read
  // follows a redirect as a request of its own.
  async function request(url, options = {}, done = () => false) {
    for (let attempt = 1, refusals = 0, hops = 0; ; ) {
      const mine = turn;
      turn = turn.then(() => sleep(requestIntervalMs));
      await mine;

      let response;
      let failure;
      try {
        response = await fetchImpl(url, { ...options, redirect: 'manual' });
      } catch (error) {
        failure = error;
      }
      const status = response?.status;
      const location = !options.method && status >= 300 && status < 400 && response.headers.get('location');

      if (status === 429) {
        await response.arrayBuffer();
        await wait(retryAfterMs(response) ?? Math.min(60_000, 1000 * 2 ** refusals++), `${url} returned 429`);
      } else if (location && hops++ < 5) {
        await response.arrayBuffer();
        url = new URL(location, url).href;
      } else if (attempt < maxAttempts && (failure || [402, 408, 425].includes(status) || status >= 500)) {
        await response?.arrayBuffer();
        await wait(
          status === 402 ? fundsWaitMs : 500 * 2 ** (attempt - 1),
          failure ? `${url} failed: ${failure.message}` : `${url} returned ${status}`
        );
        if (await done()) return undefined;
        attempt += 1;
      } else if (failure) {
        throw failure;
      } else {
        return response;
      }
    }
  }

  return { request, waitedMs: () => waitedMs };
}

// An item's bytes as the bundler serves them, or nothing when it does not
// serve the item.
async function readItem(bundler, id, client) {
  const response = await client.request(`${bundler.name}/${id}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return response.ok ? bytes : undefined;
}

// Finds, for a file, an item among `known` with the same content type and
// bytes. The bytes are read back from the bundler and compared, so a file
// keeps an earlier item only when that item can be downloaded and is exactly
// this file.
function reuseKnownItems(bundler, known, client) {
  return async ({ data, contentType, tags }) => {
    for (const item of known) {
      if (item.size !== data.length || item.contentType !== contentType) continue;
      // Identical Lua bytes with another plan or pool size compute a different page.
      if (
        tags &&
        (item.tags.length !== tags.length + 1 ||
          !tags.every(({ name, value }) => item.tags.some((tag) => tag.name === name && tag.value === value)))
      ) {
        continue;
      }
      if ((await readItem(bundler, item.id, client))?.equals(data)) return item.id;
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
    items.push(await signOrReuse(jwk, reuse, file.path, data, contentType));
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

// The bundler runs a request before it charges for it, so an item it answers
// 402 for, or drops the connection on, may be stored all the same. Before the
// item is posted again it is read back by its ID, and it is posted again only
// if the bundler does not serve it. It is never signed again.
async function uploadDataItem(bundler, item, client) {
  const response = await client.request(
    bundler.uploadUrl,
    {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/ans104' },
      body: item.raw,
    },
    async () => (await readItem(bundler, item.id, client)) !== undefined
  );
  if (!response) return;

  const body = await response.text();
  if (!response.ok) throw new Error(`Bundler returned ${response.status} for ${item.path}: ${body.slice(0, 500)}`);
  const id = JSON.parse(body).id;
  if (id !== item.id) throw new Error(`Bundler stored ${item.path} as ${id}, expected ${item.id}`);
}

export async function publishArweaveManifest({
  directory,
  homepage = false,
  jwk,
  bundler = resolveBundler(),
  excludes = DEFAULT_EXCLUDES,
  dryRun = false,
  confirmUpload = false,
  concurrency = 1,
  requestIntervalMs = REQUEST_INTERVAL_MS,
  fundsWaitMs = FUNDS_WAIT_MS,
  maxWaitMs = MAX_WAIT_MS,
  fetchImpl = globalThis.fetch,
  onPlan = () => {},
  onProgress = () => {},
  onWait = () => {},
}) {
  if (dryRun === confirmUpload) throw new Error('Pass exactly one of --dry-run or --confirm-upload');
  if (!jwk && !dryRun) throw new Error('An upload needs --wallet <jwk file>');

  const ephemeral = !jwk;
  const wallet = jwk || generateWallet();
  const client = bundlerClient({ fetchImpl, requestIntervalMs, fundsWaitMs, maxWaitMs, onWait });
  // A key made for this dry run has signed nothing before.
  const known = ephemeral
    ? []
    : await signerItems({ bundler, address: walletAddress(wallet), fetchImpl: client.request });
  const reuse = reuseKnownItems(bundler, known, client);
  const signed = homepage
    ? { items: await signHomepage(wallet, reuse), excludedCount: 0 }
    : await signStaticManifest({ directory, jwk: wallet, excludes, reuse });
  const all = homepage ? signed.items : [...signed.items, signed.manifestItem];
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
    ...(homepage
      ? { homepage: { plan: signed.items[0].id, script: signed.items[1].id } }
      : { id: signed.manifestItem.id, manifest: signed.manifest }),
  };

  if (dryRun) return report;
  onPlan(report);

  // Largest asset first so a size refusal comes early. For the homepage,
  // finish the plan before uploading the program that names it.
  const queue = signed.items.filter((item) => !item.reused);
  if (!homepage) queue.sort((left, right) => right.raw.length - left.raw.length);
  const workerCount = homepage ? 1 : Math.max(1, Math.min(Number(concurrency) || 1, queue.length));
  const uploaded = [];
  let nextIndex = 0;

  async function uploadNext() {
    while (nextIndex < queue.length) {
      const item = queue[nextIndex++];
      await uploadDataItem(bundler, item, client);
      uploaded.push(item);
      onProgress({ completed: uploaded.length, total: queue.length, path: item.path, id: item.id });
    }
  }

  try {
    await Promise.all(Array.from({ length: workerCount }, () => uploadNext()));
    if (!homepage) await uploadDataItem(bundler, signed.manifestItem, client);
  } catch (error) {
    // The other workers stop after the item each is on.
    nextIndex = queue.length;
    throw new Error(
      `${error.message}\n` +
        (homepage ? 'Stopped publishing the homepage' : 'Stopped before the path manifest') +
        `, with these ${uploaded.length} of ${queue.length} files uploaded. They ` +
        'stay at the bundler: the next run keeps every item it can read back and uploads only the rest.\n' +
        uploaded.map((item) => `  ${item.id}  ${item.path}`).join('\n'),
      { cause: error }
    );
  }
  return { ...report, waitedMs: client.waitedMs() };
}

// What a run uploads and what it keeps, known before the first upload.
export function formatPlan(report) {
  const lines = [
    `Bundler: ${report.bundler} (${report.uploadUrl})`,
    `Signer: ${report.signer}${report.ephemeralSigner ? ' (throwaway key, generated for this dry run)' : ''}`,
    report.homepage
      ? 'Items: 2 (editorial plan and Lua program)'
      : `Items: ${report.itemCount} (${report.fileCount} files + the path manifest; ${report.excludedCount} files excluded)`,
    `Unchanged: ${report.reusedCount} files keep an item of the signer's that reads back identical`,
    `To upload: ${report.fileCount - report.reusedCount} files${report.homepage ? '' : ' and the path manifest'}`,
    `Bytes: ${report.dataBytes} of file data, ${report.itemBytes} to upload as signed ANS-104 items`,
    'Largest items to upload:',
    ...report.largest.map((item) => `  ${String(item.itemBytes).padStart(9)}  ${item.path}  [${item.contentType}]`),
  ];
  return `${lines.join('\n')}\n`;
}

export function formatReport(report) {
  if (report.homepage) {
    return `HOMEPAGE_SCRIPT_ID=${report.homepage.script}\nHOMEPAGE_PLAN_ID=${report.homepage.plan}\n`;
  }
  if (report.dryRun) {
    return (
      `DRY RUN: nothing was uploaded.\n${formatPlan(report)}` +
      `Manifest ID (this signing only; signatures are randomized): ${report.id}\n`
    );
  }
  const lines = [
    `Uploaded: ${report.itemCount - report.reusedCount} items, ${report.itemBytes} bytes, ` +
      `after ${Math.round(report.waitedMs / 1000)} s of waiting on the bundler.`,
    `Manifest ID: ${report.id}`,
    `At the bundler now: ${report.bundler}/${report.id}/`,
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
        '         [--include-source-maps] [--concurrency 1] [--homepage]\n' +
        '--homepage publishes only the plan and Lua and prints the two build inputs.\n' +
        '--dry-run signs what would be uploaded and prints sizes; it uploads nothing.\n' +
        '--confirm-upload uploads, permanently, and needs --wallet. There is no default wallet.\n' +
        'The bundler is a HyperBEAM node: items go to its ~bundler@1.0/tx.\n' +
        "--balance prints the wallet's allowance at the bundler and uploads nothing.\n" +
        'A file keeps an item the wallet already has at the bundler when that item downloads\n' +
        'with the same bytes; only the other files and a new path manifest are uploaded.\n' +
        'A 429 waits as its Retry-After says and a 402 waits ' +
        `${FUNDS_WAIT_MS / 60_000} minutes for the allowance to refill.\n` +
        `A run waits ${MAX_WAIT_MS / 60_000} minutes in all at most, then stops and lists what it uploaded; ` +
        'the next run keeps it.\n'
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

  const homepage = args.includes('--homepage');
  const planOutput = homepage ? process.stderr : process.stdout;
  const report = await publishArweaveManifest({
    homepage,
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
    onPlan: (plan) => planOutput.write(formatPlan(plan)),
    onProgress({ completed, total }) {
      if (completed === total || completed - lastReported >= 25) {
        lastReported = completed;
        process.stderr.write(`Uploaded ${completed}/${total} files\n`);
      }
    },
    onWait: ({ ms, reason }) => process.stderr.write(`Waiting ${ms / 1000} s: ${reason}\n`),
  });

  if (homepage && report.dryRun) {
    process.stderr.write(`DRY RUN: nothing was uploaded. IDs apply only to this signing.\n${formatPlan(report)}`);
  }
  process.stdout.write(formatReport(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message || error}\n`);
    process.exitCode = 1;
  });
}
