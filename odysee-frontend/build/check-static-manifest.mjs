import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import dotenvDefaults from 'dotenv-defaults';
import { validateStaticBuild } from './static-manifest.mjs';

// The environment the build read.
dotenvDefaults.config({ silent: true, defaults: '.env.defaults' });

const directory = path.resolve(process.argv[2] || 'web/dist/public');
const files = await validateStaticBuild(directory);
const index = await fs.readFile(path.join(directory, 'index.html'), 'utf8');
const serverTemplate = await fs.readFile(path.join(directory, 'index-web.html'), 'utf8');

function fail(message) {
  throw new Error(`Static manifest build check failed: ${message}`);
}

const indexUrls = [...index.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
const bootstrap = index.match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!bootstrap?.includes('window.__ODYSEE_MANIFEST_PREFIX__')) fail('manifest prefix bootstrap is missing');
const prefix = '/' + 'M'.repeat(43);
for (const pathname of [prefix, prefix + '/', '/', prefix + '/x']) {
  const replacements = [];
  const location = { pathname, search: '?q', hash: '#h', replace: (url) => replacements.push(url) };
  const document = { createElement: () => ({}), head: { appendChild() {} } };
  runInNewContext(bootstrap, { location, document, window: {} });
  assert.deepEqual(replacements, pathname === prefix ? [prefix + '/?q#h'] : [], pathname);
}

if (!indexUrls.some((url) => url.startsWith('./assets/'))) fail('index.html has no relative entry asset');
if (indexUrls.some((url) => /^\/(?:assets|font|img|public)\//.test(url))) {
  fail('index.html contains a root-relative local asset');
}

const cssFiles = files.filter((file) => file.path.endsWith('.css'));
for (const file of cssFiles) {
  const css = await fs.readFile(file.absolutePath, 'utf8');
  if (/url\(\s*['"]?\/(?!\/)/.test(css)) fail(`${file.path} contains a root-relative url()`);
}

const assetFiles = files.filter((file) => file.path.startsWith('assets/'));
if (assetFiles.some((file) => !/^[A-Za-z0-9_.-]+$/.test(path.basename(file.path)))) {
  fail('an emitted asset name contains a HyperBEAM-reserved character');
}

// The bundle runs on whichever node serves it. Its node is the origin the
// page came from: no emitted file holds the address of the node this build
// read, and index.html has no tag that points the page at one.
if (/<meta[^>]*hyperbeam-node/i.test(index)) fail('index.html names a node in a hyperbeam-node meta');
const nodeAddresses = ['ODYSEE_HYPERBEAM_NODE_API', 'HYPERBEAM_BASE_URL', 'HYPERBEAM_PLAYBACK_URL']
  .map((key) => String(process.env[key] || '').replace(/\/+$/, ''))
  .filter(Boolean)
  .flatMap((address) => [address, URL.canParse(address) ? new URL(address).host : address]);
for (const file of files) {
  const contents = await fs.readFile(file.absolutePath, 'latin1');
  if (nodeAddresses.some((address) => contents.includes(address))) fail(`${file.path} embeds a node address`);
}

const ids = new Set([process.env.HOMEPAGE_SCRIPT_ID, process.env.HOMEPAGE_PLAN_ID]);
for (const file of assetFiles.filter((file) => file.path.endsWith('.js'))) {
  const js = await fs.readFile(file.absolutePath, 'utf8');
  if (/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/.test(js)) fail(`${file.path} embeds a node address`);
  for (const id of ids) {
    if (id && js.includes(id)) ids.delete(id);
  }
}
if (ids.size) fail('homepage script or plan ID missing from the bundle');

const templateAssetUrls = [...serverTemplate.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)].map((match) => match[1]);
if (!templateAssetUrls.length || templateAssetUrls.some((url) => !url.startsWith('/public/assets/'))) {
  fail('index-web.html assets are not rooted under /public/');
}
if (serverTemplate.includes('window.__ODYSEE_MANIFEST_PREFIX__')) {
  fail('the dynamic server template contains the manifest bootstrap');
}

process.stdout.write(`Static manifest build check passed (${files.length} files).\n`);
