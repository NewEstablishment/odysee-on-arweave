import { STORE_ITEM_PATH } from '../ui/util/nativeWrite.mjs';
import { generateWallet, signDataItem } from './arweave-manifest.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANIFEST_CONTENT_TYPE = 'application/x.arweave-manifest+json';
export const MANIFEST_ID_REGEX = /^[A-Za-z0-9_-]{43}$/;

const RESERVED_PATH_CHARACTERS = /[~&()+=]/;
// HyperBEAM treats a key that starts with `priv`, in any case, as private and
// never serves it: a manifest path with such a segment answers 404.
const PRIVATE_PATH_SEGMENT = /^priv/i;
const CONTENT_TYPES = new Map([
  ['.css', 'text/css'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'application/javascript'],
  // application/json bodies are structurally parsed by the node's /id handler
  // (translation keys become message keys/headers), so store JSON files opaquely.
  ['.json', 'text/plain'],
  ['.map', 'text/plain'],
  ['.mjs', 'application/javascript'],
  ['.mp4', 'video/mp4'],
  ['.otf', 'font/otf'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
  ['.txt', 'text/plain'],
  ['.wasm', 'application/wasm'],
  ['.webm', 'video/webm'],
  ['.webmanifest', 'text/plain'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml'],
]);

export function contentTypeForPath(filePath) {
  return CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream';
}

export function assertManifestPath(relativePath) {
  const normalized = String(relativePath).split(path.sep).join('/');
  const segments = normalized.split('/');

  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\\') ||
    segments.some((segment) => !segment || segment === '.' || segment === '..' || PRIVATE_PATH_SEGMENT.test(segment)) ||
    RESERVED_PATH_CHARACTERS.test(normalized)
  ) {
    throw new Error(`Unsafe manifest path: ${relativePath}`);
  }

  return normalized;
}

export async function listStaticFiles(directory) {
  const root = path.resolve(directory);
  const rootStat = await fs.stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) throw new Error(`Static build directory not found: ${root}`);

  const files = [];

  async function visit(currentDirectory) {
    const entries = await fs.readdir(currentDirectory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const absolutePath = path.join(currentDirectory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not supported: ${absolutePath}`);
      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile()) {
        files.push({
          absolutePath,
          path: assertManifestPath(path.relative(root, absolutePath)),
        });
      }
    }
  }

  await visit(root);
  return files;
}

export async function validateStaticBuild(directory) {
  const files = await listStaticFiles(directory);
  if (!files.some((file) => file.path === 'index.html')) {
    throw new Error(`Static build has no index.html: ${path.resolve(directory)}`);
  }
  return files;
}

export function createPathManifest(fileIds) {
  const entries = fileIds instanceof Map ? [...fileIds.entries()] : Object.entries(fileIds);
  entries.sort(([left], [right]) => left.localeCompare(right));

  const paths = {};
  for (const [relativePath, id] of entries) {
    const safePath = assertManifestPath(relativePath);
    if (!MANIFEST_ID_REGEX.test(id)) throw new Error(`Invalid stored ID for ${safePath}: ${id}`);
    paths[safePath] = { id };
  }

  if (!paths['index.html']) throw new Error('Path manifest requires index.html');

  return {
    manifest: 'arweave/paths',
    version: '0.1.0',
    index: { path: 'index.html' },
    paths,
  };
}

async function storedIdFromResponse(response, id) {
  if (!response.ok) throw new Error(`HyperBEAM write failed with ${response.status}`);
  const stored = await response.json();
  if (stored.commitments?.[id]?.['commitment-device'] !== 'ans104@1.0') {
    throw new Error('HyperBEAM did not store the signed item');
  }
  return id;
}

// Each file is an ANS-104 item the key signs, stored on the node by one POST.
async function writeStoredMessage(nodeUrl, body, contentType, jwk, fetchImpl) {
  const { id, raw } = await signDataItem(jwk, body, contentType);
  const maxAttempts = 4;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${nodeUrl}${STORE_ITEM_PATH}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/octet-stream' },
        body: raw,
        redirect: 'error',
        signal:
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(30_000)
            : undefined,
      });
      const retryableStatus = [408, 425, 429].includes(response.status) || response.status >= 500;
      if (!retryableStatus || attempt === maxAttempts) return storedIdFromResponse(response, id);
      await response.body?.cancel();
      lastError = new Error(`HyperBEAM write temporarily returned ${response.status}`);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** (attempt - 1)));
  }

  throw lastError;
}

async function verifyManifestIndex(nodeUrl, manifestId, expectedIndex, fetchImpl) {
  const response = await fetchImpl(`${nodeUrl}/${manifestId}`, { headers: { accept: 'text/html' } });
  if (!response.ok) throw new Error(`Published manifest returned ${response.status}`);

  const actualIndex = Buffer.from(await response.arrayBuffer());
  if (!actualIndex.equals(expectedIndex))
    throw new Error('Published manifest index does not match the built index.html');
}

// Without a key, a new one signs this publication alone.
export async function publishStaticManifest({
  directory,
  nodeUrl,
  jwk = generateWallet(),
  concurrency = 1,
  verify = true,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
}) {
  if (typeof fetchImpl !== 'function') throw new Error('A Fetch API implementation is required');

  const normalizedNodeUrl = String(nodeUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(normalizedNodeUrl)) throw new Error('A valid HyperBEAM node URL is required');

  const files = await validateStaticBuild(directory);
  const workerCount = Math.max(1, Math.min(Number(concurrency) || 1, files.length));
  const fileIds = new Map();
  let nextIndex = 0;
  let completed = 0;

  async function uploadNext() {
    while (nextIndex < files.length) {
      const file = files[nextIndex++];
      const body = await fs.readFile(file.absolutePath);
      const id = await writeStoredMessage(normalizedNodeUrl, body, contentTypeForPath(file.path), jwk, fetchImpl);
      fileIds.set(file.path, id);
      completed += 1;
      onProgress({ completed, total: files.length, path: file.path, id });
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => uploadNext()));

  const manifest = createPathManifest(fileIds);
  const manifestId = await writeStoredMessage(
    normalizedNodeUrl,
    JSON.stringify(manifest),
    MANIFEST_CONTENT_TYPE,
    jwk,
    fetchImpl
  );

  if (verify) {
    const expectedIndex = await fs.readFile(path.join(path.resolve(directory), 'index.html'));
    await verifyManifestIndex(normalizedNodeUrl, manifestId, expectedIndex, fetchImpl);
  }

  return {
    id: manifestId,
    url: `${normalizedNodeUrl}/${manifestId}`,
    fileCount: files.length,
    manifest,
  };
}

export function argumentValue(args, name, fallback) {
  const directIndex = args.indexOf(name);
  if (directIndex !== -1) return args[directIndex + 1] || fallback;
  const prefix = `${name}=`;
  return args.find((argument) => argument.startsWith(prefix))?.slice(prefix.length) || fallback;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    process.stdout.write(
      'Usage: pnpm publish:manifest [-- --dir web/dist/public --node http://127.0.0.1:10000 --wallet <jwk file>\n' +
        '  --concurrency 1 --no-verify]\n' +
        'Environment: HYPERBEAM_BASE_URL or ODYSEE_HYPERBEAM_NODE_API.\n' +
        'Without --wallet, a new key signs the files and the manifest.\n'
    );
    return;
  }

  const directory = path.resolve(argumentValue(args, '--dir', 'web/dist/public'));
  const nodeUrl = argumentValue(
    args,
    '--node',
    process.env.HYPERBEAM_BASE_URL || process.env.ODYSEE_HYPERBEAM_NODE_API || ''
  );
  const concurrency = Number(argumentValue(args, '--concurrency', '1'));
  const walletPath = argumentValue(args, '--wallet', '');
  const jwk = walletPath ? JSON.parse(await fs.readFile(path.resolve(walletPath), 'utf8')) : undefined;
  let lastReported = 0;

  const result = await publishStaticManifest({
    directory,
    nodeUrl,
    jwk,
    concurrency,
    verify: !args.includes('--no-verify'),
    onProgress({ completed, total }) {
      if (completed === total || completed - lastReported >= 25) {
        lastReported = completed;
        process.stderr.write(`Uploaded ${completed}/${total} files\n`);
      }
    },
  });

  process.stdout.write(`Manifest ID: ${result.id}\nManifest URL: ${result.url}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message || error}\n`);
    process.exitCode = 1;
  });
}
