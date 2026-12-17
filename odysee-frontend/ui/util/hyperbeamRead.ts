// The one form for every read by ID or store path. Stock v0.11.1 answers a
// plain `GET /<ID>` on a name host with the page itself, and the page cannot
// tell whether its node (or `?hb-node=`) is one; upload messages also sign
// the read path they name. The cache device reads through the same store
// list on every host.
export function hyperbeamStoreReadPath(path: string, field?: string): string {
  return `~cache@1.0/read${field ? '/' + field : ''}?read=${encodeURIComponent(path)}`;
}
