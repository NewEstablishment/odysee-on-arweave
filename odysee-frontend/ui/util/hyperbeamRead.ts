// A read by ID takes the plain form, `GET /<ID>[/<field>]`, so the reply is
// the message as committed (an LBRY transaction keeps its lbry@1.0
// commitment): on the node that serves this page (or its playback worker)
// under /<ManifestID>/, and on any other node, such as one named by
// `?hb-node=`, which is a node origin. Where `GET /<ID>` is the page itself,
// at the origin root of the node serving it (a name host, or a development
// or web server), the page reads through the cache device, which resolves the
// same store list but replies under the node's own commitment. So does a
// reader with no page (the web server's own reads), which cannot tell a name
// host from a node.
const MANIFEST_PATH = /^\/[A-Za-z0-9_-]{43}(?=\/|$)/;
const ID = /^[A-Za-z0-9_-]{43}$/;

export function hyperbeamReadUrl(node: string, id: string, field?: string): string {
  const here = globalThis.location;
  const plain = ID.test(id) && Boolean(here) && (here.origin !== node || MANIFEST_PATH.test(here.pathname));
  return plain ? `${node}/${id}${field ? '/' + field : ''}` : `${node}/${hyperbeamStoreReadPath(id, field)}`;
}

// The cache form works on every node. Store paths, and signed messages that
// name where their data is read, use it.
export function hyperbeamStoreReadPath(path: string, field?: string): string {
  return `~cache@1.0/read${field ? '/' + field : ''}?read=${encodeURIComponent(path)}`;
}
