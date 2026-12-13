import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { allowHyperbeamCompatibilityReads } from 'util/hyperbeamMode';
import { manifestAssetPath } from 'util/manifest-prefix';

export function legacyPlaybackUrl(node: string, outpoint: string) {
  if (!node || typeof window === 'undefined' || !/^[0-9a-f]{64}:\d+$/.test(outpoint)) return '';
  const url = new URL(manifestAssetPath(`lbry/${outpoint}`), window.location.origin);
  url.searchParams.set('node', new URL(node).origin);
  return url.href;
}

// Ignore cached file URLs and URLs supplied by a historical claim.
export function legacyClaimUrl(claim?: Claim) {
  if (!/^[0-9a-f]{64}$/i.test(claim?.txid) && !/^[0-9a-f]{40}$/i.test(claim?.claim_id)) return undefined;
  return allowHyperbeamCompatibilityReads()
    ? legacyPlaybackUrl(hyperbeamNodeBase(), `${claim.txid}:${claim.nout}`)
    : '';
}

export function isLegacyPlaybackUrl(source?: string) {
  return Boolean(
    source && typeof window !== 'undefined' && source.startsWith(window.location.origin + manifestAssetPath('lbry/'))
  );
}

export async function requirePlaybackWorker() {
  const workers = navigator.serviceWorker;
  if (!workers || !window.isSecureContext) throw new Error('Service workers unavailable');
  const script = new URL(manifestAssetPath('legacy-playback.js'), location.origin);
  const controlled = () => workers.controller?.scriptURL === script.href;
  if (controlled()) return;

  // The script's directory is the largest allowed scope. A forced reload
  // can leave an active worker with an uncontrolled page.
  const registration = await workers.register(script);
  if (controlled()) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      workers.removeEventListener('controllerchange', changed);
      reject(new Error('Playback worker did not take control'));
    }, 10000);
    function changed() {
      if (!controlled()) return;
      clearTimeout(timer);
      workers.removeEventListener('controllerchange', changed);
      resolve();
    }
    workers.addEventListener('controllerchange', changed);
    registration.active?.postMessage('claim');
  });
}
