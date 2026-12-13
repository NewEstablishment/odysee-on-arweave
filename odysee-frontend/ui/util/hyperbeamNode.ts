export const HYPERBEAM_NODE_META_NAME = 'hyperbeam-node';

export function resolveHyperbeamNodeBase(params: {
  override?: string;
  manifestOrigin?: string;
  baseUrl?: string;
  nodeApi?: string;
}): string {
  const override = normalizeBase(params.override);
  if (override) return override;
  const manifestOrigin = normalizeBase(params.manifestOrigin);
  if (manifestOrigin) return manifestOrigin;
  return normalizeBase(params.baseUrl) || normalizeBase(params.nodeApi);
}

// A bundle served from somewhere that is not its node (an Arweave gateway)
// is pointed at one by the <meta name="hyperbeam-node"> in index.html, which
// the build fills in and a deployer can edit without rebuilding.
export function resolveHyperbeamNodeOverride(meta?: string | null): string {
  return nodeOrigin(meta);
}

const detectedOverride =
  typeof document === 'undefined'
    ? ''
    : resolveHyperbeamNodeOverride(
        document.querySelector(`meta[name="${HYPERBEAM_NODE_META_NAME}"]`)?.getAttribute('content')
      );

export function hyperbeamNodeOverride(): string {
  return detectedOverride;
}

// Stock HyperBEAM does not resolve bare store paths; arbitrary store paths
// are served by the cache device (`~cache@1.0/read?read=<path>`), the same
// shape hb_store_remote_node uses. Every odysee/* read builds its request
// path here, so a node-side bare-path surface would be a one-line change.
// A read by ID is built here as well, `key` naming a key of that message. A
// node that serves the page under a name resolves the first part of a path
// inside the page's manifest, so an ID is never that part.
export function hyperbeamStoreReadPath(path: string, key: string = ''): string {
  return `~cache@1.0/read${key && `/${key}`}?read=${encodeURIComponent(path)}`;
}

// A stored media reference is a full URL, a device path, or the bytes of a
// message by ID (`/<id>`, as a native upload's `streaming-url` carries it).
// Those bytes are the `body` of the message.
export function resolveHyperbeamMediaUrl(baseUrl: string, url: any): string {
  if (typeof url !== 'string' || !url) return '';
  if (/^https?:\/\//.test(url)) return url;
  if (!baseUrl || !url.startsWith('/')) return url;
  return url.startsWith('/~') ? `${baseUrl}${url}` : `${baseUrl}/${hyperbeamStoreReadPath(url.slice(1), 'body')}`;
}

function nodeOrigin(value: any): string {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}

function normalizeBase(value: any): string {
  return typeof value === 'string' ? value.replace(/\/+$/, '') : '';
}
