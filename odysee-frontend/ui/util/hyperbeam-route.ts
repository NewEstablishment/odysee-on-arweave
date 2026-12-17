// An immutable unit is named by its ID. A legacy claim is named by its path
// in the message of the LBRY transaction that holds it: `<TxID>/outputs/<nout>`.
// An LBRY URI cannot hold `/`, so there the path is written with `.`.
const ID = '[0-9A-Za-z_-]{41,128}';
const CLAIM_PATH = '([0-9A-Za-z_-]{43})/outputs/(0|[1-9][0-9]*)';
const LOCATOR_PATTERN = new RegExp(`^(?:${ID}|${CLAIM_PATH})$`);
const CLAIM_PATH_PATTERN = new RegExp(`^${CLAIM_PATH}$`);
const IMMUTABLE_TOKEN_PATTERN = /^immutable_([0-9A-Za-z_.-]+)$/;

export const HYPERBEAM_IMMUTABLE_WEB_PREFIX = '/$/id/';

export function claimPath(txId: string, nout: number): string {
  return `${txId}/outputs/${nout}`;
}

export function claimPathParts(locator: any): { id: string; nout: number } | null {
  const match = CLAIM_PATH_PATTERN.exec(String(locator ?? ''));
  return match ? { id: match[1], nout: Number(match[2]) } : null;
}

export function hyperbeamImmutableIdFromToken(token: string): string | undefined {
  const locator = token.match(IMMUTABLE_TOKEN_PATTERN)?.[1].replaceAll('.', '/');
  return locator && LOCATOR_PATTERN.test(locator) ? locator : undefined;
}

export function normalizeHyperbeamImmutableId(value?: string | null): string | undefined {
  if (!value) return undefined;

  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  return LOCATOR_PATTERN.test(decoded) ? decoded : hyperbeamImmutableIdFromToken(decoded);
}

export function hyperbeamImmutableIdFromClaim(claim?: Claim | null): string | undefined {
  const source = claim as any;
  return normalizeHyperbeamImmutableId(
    source?.hyperbeam?.immutable_id ||
      source?.hyperbeam?.['immutable-id'] ||
      source?.immutable_id ||
      source?.['immutable-id']
  );
}

export function hyperbeamImmutableUri(immutableId?: string | null): string | undefined {
  const normalized = normalizeHyperbeamImmutableId(immutableId);
  return normalized && `lbry://immutable_${normalized.replaceAll('/', '.')}`;
}

export function hyperbeamImmutableUriFromClaim(claim?: Claim | null): string | undefined {
  return hyperbeamImmutableUri(hyperbeamImmutableIdFromClaim(claim));
}

export function hyperbeamImmutableIdFromUri(uri?: string | null): string | undefined {
  if (!uri) return undefined;

  const token = uri
    .replace(/^lbry:\/\//, '')
    .split('/')
    .pop();
  return token ? hyperbeamImmutableIdFromToken(token) : undefined;
}

export function hyperbeamImmutableWebPath(immutableId?: string | null): string | undefined {
  const normalized = normalizeHyperbeamImmutableId(immutableId);
  return normalized && `${HYPERBEAM_IMMUTABLE_WEB_PREFIX}${normalized}`;
}

export function isHyperbeamImmutableWebPath(pathname?: string | null): boolean {
  return Boolean(pathname?.startsWith(HYPERBEAM_IMMUTABLE_WEB_PREFIX));
}
