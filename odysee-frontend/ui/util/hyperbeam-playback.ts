import { fetchStoreStreamEvidenceForUri, hyperbeamStoreReadPath } from 'util/hyperbeam';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';

// The playback request URL is a plain read-only store GET: the node's
// `odysee/stream/<uri>` store path returns the stream claim evidence message
// (claim + sd-hash), from which the media URL is constructed.
export function buildHyperbeamPlaybackUrl(uri: string): string {
  const node = hyperbeamNode();
  return node ? `${node}/${hyperbeamStoreReadPath(`odysee/stream/${uri}`)}` : '';
}

function hyperbeamNode() {
  return hyperbeamNodeBase();
}

export async function fetchHyperbeamPlaybackUrl(uri: string): Promise<string> {
  const requestUrl = buildHyperbeamPlaybackUrl(uri);
  if (!requestUrl) return '';

  const playbackUrl = await fetchStoreStreamEvidenceForUri(uri)
    .then(hyperbeamMediaUrlFromPayload)
    .catch(() => '');
  if (!playbackUrl) {
    // eslint-disable-next-line no-console
    console.warn(`[hyperbeam] playback resolution failed for ${uri}; falling back to legacy CDN (node: ${requestUrl})`);
  }
  return playbackUrl;
}

function hyperbeamMediaUrlFromPayload(payload: any): string {
  const node = hyperbeamNode();
  if (!node || !payload) return '';

  const txid = payload.txid;
  const nout = payload.nout;
  const outpoint = payload.outpoint || (txid != null && nout != null ? `${txid}:${nout}` : '');
  if (outpoint) {
    return `${node}/${hyperbeamStoreReadPath(`odysee/media/stream-id/${outpoint}`)}`;
  }

  return '';
}
