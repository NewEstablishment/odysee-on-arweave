// The only node requests used by the playback worker. Always get a whole
// object. Never copy the video element's headers or follow a redirect.
export function streamRecordUrl(node: string, outpoint: string) {
  return `${node}/~odysee-store@1.0/read?read=odysee/stream-id/${outpoint}&accept-bundle=true`;
}

export function readStreamRecord(node: string, outpoint: string) {
  return fetch(streamRecordUrl(node, outpoint), {
    credentials: 'omit',
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
}

export function readDescriptor(node: string, hash: string) {
  return readBytes(`${node}/~odysee-store@1.0/descriptor?hash=${hash}`);
}

export function readBlob(node: string, hash: string, signal?: AbortSignal) {
  return readBytes(`${node}/~odysee-store@1.0/blob?hash=${hash}`, signal);
}

async function readBytes(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal });
  if (response.status !== 200) throw new Error(`LBRY read failed (HTTP ${response.status})`);
  return response.arrayBuffer();
}
