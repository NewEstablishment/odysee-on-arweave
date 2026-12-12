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
