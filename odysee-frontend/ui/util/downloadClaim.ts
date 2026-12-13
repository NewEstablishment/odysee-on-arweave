import { doToast } from 'redux/actions/notifications';
import { isLegacyPlaybackUrl, requirePlaybackWorker } from 'util/hyperbeam-playback';

export async function webDownloadClaim(
  streamingUrl: string,
  fileName: string | null | undefined,
  isSecure: boolean | null | undefined,
  uriAccessKey: UriAccessKey | null | undefined
) {
  const url = new URL(streamingUrl);
  // Existing usages allowed null string. Try to capture that scenario
  assert(fileName, 'Trying to download an empty fileName');

  // Download navigation can bypass a worker. Only offer the browser a
  // completed Blob after the worker has checked the entire response.
  if (isLegacyPlaybackUrl(streamingUrl)) {
    try {
      await requirePlaybackWorker();
      const response = await fetch(streamingUrl);
      if (!response.ok) throw new Error('Download failed');
      const objectUrl = URL.createObjectURL(await response.blob());
      save(objectUrl, fileName);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch {
      window.store.dispatch(doToast({ message: __('Unable to verify this download.'), isError: true }));
    }
    return;
  }

  if (!isSecure) {
    url.searchParams.set('download', 'true');
  }

  if (uriAccessKey) {
    url.searchParams.set('signature', uriAccessKey.signature);
    url.searchParams.set('signature_ts', uriAccessKey.signature_ts);
  }

  save(url.toString(), fileName);
}

function save(url: string, fileName: string) {
  const element = document.createElement('a');
  element.href = url;
  element.setAttribute('download', fileName || '');
  element.click();
  element.remove();
}
