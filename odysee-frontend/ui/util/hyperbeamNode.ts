export const HYPERBEAM_NODE_STORAGE_KEY = 'odysee-hyperbeam-node';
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
// is pointed at one without a rebuild. `?node=<origin>` is remembered for the
// serving origin and an empty `?node=` forgets it; otherwise the
// <meta name="hyperbeam-node"> in index.html applies.
export function resolveHyperbeamNodeOverride(params: {
  query: string;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  meta?: string | null;
}): string {
  const requested = new URLSearchParams(params.query).get('node');
  if (requested !== null) {
    const node = nodeOrigin(requested);
    if (node) params.storage.setItem(HYPERBEAM_NODE_STORAGE_KEY, node);
    else params.storage.removeItem(HYPERBEAM_NODE_STORAGE_KEY);
  }

  return nodeOrigin(params.storage.getItem(HYPERBEAM_NODE_STORAGE_KEY)) || nodeOrigin(params.meta);
}

// Under a manifest the app is hash-routed and the bootstrap in index.html may
// have folded the query into the hash, so look there too.
const detectedOverride =
  typeof window === 'undefined'
    ? ''
    : resolveHyperbeamNodeOverride({
        query: window.location.search || window.location.hash.replace(/^[^?]*/, ''),
        storage: window.localStorage,
        meta: document.querySelector(`meta[name="${HYPERBEAM_NODE_META_NAME}"]`)?.getAttribute('content'),
      });

export function hyperbeamNodeOverride(): string {
  return detectedOverride;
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
