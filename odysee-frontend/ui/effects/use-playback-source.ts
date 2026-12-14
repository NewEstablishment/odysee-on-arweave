import { useEffect, useState } from 'react';
import { isLegacyPlaybackUrl, requirePlaybackWorker } from 'util/hyperbeam-playback';

// A legacy URL belongs to the manifest worker. Never render it during registration,
// including the first render after changing claims.
export default function usePlaybackSource(url?: string, pdf = false) {
  const legacy = isLegacyPlaybackUrl(url);
  const [resolved, setResolved] = useState<{ url: string; pdf: boolean; source: string | null }>();
  useEffect(() => {
    if (!legacy) return;
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string;
    async function resolve() {
      await requirePlaybackWorker();
      if (signal.aborted) return;
      if (pdf) {
        // The worker serves documents as octet-stream. Give the browser's PDF
        // viewer a typed Blob only after the entire response has verified.
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error('Failed to load');
        const blob = await response.blob();
        if (signal.aborted) return;
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, 'application/pdf'));
      }
      setResolved({ url, pdf, source: objectUrl || url });
    }
    resolve().catch(() => {
      if (!signal.aborted) setResolved({ url, pdf, source: null });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setResolved(undefined);
    };
  }, [legacy, url, pdf]);

  if (!legacy) return url;
  return resolved?.url === url && resolved.pdf === pdf ? resolved.source : undefined;
}
