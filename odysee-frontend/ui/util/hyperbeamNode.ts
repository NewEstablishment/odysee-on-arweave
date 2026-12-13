// A page has one node: the origin that served it. No build variable, tag in
// index.html or setting names another, so a bundle runs on whichever node
// serves it and does not stop working when some other node goes away.
export function hyperbeamNodeOrigin(): string {
  return typeof window === 'undefined' ? '' : window.location.origin;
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
