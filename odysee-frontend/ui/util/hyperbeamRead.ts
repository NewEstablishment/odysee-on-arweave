// A read by ID takes the plain form, `GET /<ID>[/<field>]`, on the node that
// serves this page (or its playback worker) under /<ManifestID>/: that node is
// a plain host. At the origin root (a name host, where `GET /<ID>` is the page,
// or a development server) and on another node named by `?hb-node=`, the page
// cannot tell, so it reads through the cache device, which resolves the same
// store list on every node.
const MANIFEST_PATH = /^\/[A-Za-z0-9_-]{43}(?=\/|$)/;
const ID = /^[A-Za-z0-9_-]{43}$/;

export function hyperbeamReadUrl(node: string, id: string, field?: string): string {
  const here = globalThis.location;
  const plain = ID.test(id) && here?.origin === node && MANIFEST_PATH.test(here.pathname);
  return plain ? `${node}/${id}${field ? '/' + field : ''}` : `${node}/${hyperbeamStoreReadPath(id, field)}`;
}

// The cache form works on every node. Store paths, and signed messages that
// name where their data is read, use it.
export function hyperbeamStoreReadPath(path: string, field?: string): string {
  return `~cache@1.0/read${field ? '/' + field : ''}?read=${encodeURIComponent(path)}`;
}
