// A page's node is the origin that served it. No build variable or tag in
// index.html names another, so a bundle runs on whichever node serves it and
// does not stop working when some other node goes away.
//
// The address a page is opened with may name another node for that tab:
// `?hb-node=<http(s) origin>`. The tab remembers it (sessionStorage, never
// localStorage), so it survives navigation and a reload and is not a default
// for any other tab. `?hb-node=/`, or any value that is not an origin, forgets
// it.
export const HYPERBEAM_NODE_PARAM = 'hb-node';

export function hyperbeamNodeParamOrigin(value: any): string {
  try {
    const url = new URL(value);
    const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
    return bare && /^https?:$/.test(url.protocol) ? url.origin : '';
  } catch (_e) {
    return '';
  }
}

export function resolveHyperbeamTabNode(
  search: string,
  tab: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): string {
  const params = new URLSearchParams(search);
  if (!params.has(HYPERBEAM_NODE_PARAM)) return hyperbeamNodeParamOrigin(tab?.getItem(HYPERBEAM_NODE_PARAM));
  const node = hyperbeamNodeParamOrigin(params.get(HYPERBEAM_NODE_PARAM));
  if (node) tab?.setItem(HYPERBEAM_NODE_PARAM, node);
  else tab?.removeItem(HYPERBEAM_NODE_PARAM);
  return node;
}

// The bootstrap in index.html folds a deep link's path, with its query, into
// the hash before this runs. A browser that refuses storage still reads the
// address.
function tabNodeAtLoad(): string {
  const query = window.location.search || window.location.hash.replace(/^[^?]*/, '');
  try {
    return resolveHyperbeamTabNode(query, window.sessionStorage);
  } catch (_e) {
    return resolveHyperbeamTabNode(query, null);
  }
}

const tabNode = typeof window === 'undefined' ? '' : tabNodeAtLoad();

export function hyperbeamNodeOrigin(): string {
  return typeof window === 'undefined' ? '' : tabNode || window.location.origin;
}
