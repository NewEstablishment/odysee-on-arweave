import type HlsInstance from 'hls.js';
import { isLegacyPlaybackUrl } from 'util/hyperbeam-playback';
import { nativeHlsDigest } from 'util/nativeHls';
import React from 'react';
import Lbry from 'lbry';
import { loadHlsConstructor } from 'component/viewers/videoViewer/internal/hls';
import { verifiedHlsLoader, verifiedVideoBlob } from 'services/hlsPlayback';

const PREVIEW_POSITIONS = [0.08, 0.18, 0.28, 0.38, 0.48, 0.58, 0.68, 0.78, 0.88, 0.95];
const FRAME_CYCLE_MS = 1000;

const streamingUrlCache = new Map<string, string>();

type PreviewFrames = { current: string | null; previous: string | null; frameIndex: number; progress: number };

export default function useVideoPreviewOnHover(
  streamingUrl: string | null | undefined,
  uri: string | null | undefined,
  duration: number | null | undefined,
  enabled: boolean
): PreviewFrames {
  const [frameUrl, setFrameUrl] = React.useState<string | null>(null);
  const [prevFrameUrl, setPrevFrameUrl] = React.useState<string | null>(null);
  const [frameIndex, setFrameIndex] = React.useState(0);
  const framesRef = React.useRef<string[]>([]);
  const cycleTimerRef = React.useRef<number | null>(null);
  const resolvedUrlRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!enabled || !duration || duration < 3) {
      stopCycling();
      return;
    }

    if (framesRef.current.length === PREVIEW_POSITIONS.length) {
      setFrameUrl(framesRef.current[0]);
      startCycling();
      return () => stopCycling();
    }

    const controller = new AbortController();
    const { signal } = controller;

    async function resolveAndExtract() {
      let url = streamingUrl || resolvedUrlRef.current;

      if (!url && uri) {
        const cached = streamingUrlCache.get(uri);
        if (cached) {
          url = cached;
        } else {
          try {
            const response = await Lbry.get({ uri });
            if (signal.aborted) return;
            url = response?.streaming_url;
            if (url) {
              streamingUrlCache.set(uri, url);
              resolvedUrlRef.current = url;
            }
          } catch {
            return;
          }
        }
      }

      if (!url || signal.aborted || isLegacyPlaybackUrl(url)) return;
      await extractFrames(url, duration, signal);
    }

    resolveAndExtract().catch(() => stopCycling());
    return () => {
      controller.abort();
      stopCycling();
    };
  }, [enabled, streamingUrl, uri, duration]); // eslint-disable-line react-hooks/exhaustive-deps

  async function extractFrames(url: string, dur: number, signal: AbortSignal) {
    const digest = nativeHlsDigest(url);
    const Hls = digest && (await loadHlsConstructor());
    const blob = digest && !Hls.isSupported() ? await verifiedVideoBlob(url, digest, signal) : null;
    if (signal.aborted) return;

    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    await new Promise<void>((resolve) => {
      let posIndex = framesRef.current.length;
      let hls: HlsInstance | undefined;
      let frameRequest = 0;
      if (posIndex >= 2) startCycling();

      function captureFrame() {
        canvas.width = Math.min(video.videoWidth, 480);
        canvas.height = Math.round(canvas.width * (video.videoHeight / video.videoWidth));
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        try {
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (dataUrl && dataUrl.length > 100) {
            framesRef.current.push(dataUrl);

            if (framesRef.current.length === 1) {
              setFrameUrl(dataUrl);
            } else if (framesRef.current.length === 2) {
              startCycling();
            }
          }
        } catch {
          // CORS / tainted canvas
        }
      }

      function seekNext() {
        if (posIndex >= PREVIEW_POSITIONS.length) {
          finish();
          return;
        }
        video.currentTime = dur * PREVIEW_POSITIONS[posIndex];
        posIndex++;
      }

      function finish() {
        cancelAnimationFrame(frameRequest);
        signal.removeEventListener('abort', finish);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', finish);
        video.removeEventListener('loadedmetadata', seekNext);
        hls?.destroy();
        if (blob) URL.revokeObjectURL(video.src);
        video.removeAttribute('src');
        video.load();
        resolve();
      }

      function onSeeked() {
        // With MediaSource, seeked can fire while the canvas still sees the previous frame.
        if (hls) frameRequest = requestAnimationFrame(sample);
        else sample();
      }

      function sample() {
        captureFrame();
        seekNext();
      }

      signal.addEventListener('abort', finish);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('error', finish);
      video.addEventListener('loadedmetadata', seekNext, { once: true });

      if (blob) {
        video.src = URL.createObjectURL(blob);
      } else if (digest) {
        hls = new Hls({
          loader: verifiedHlsLoader(Hls, url, digest, finish),
          // Each sample seeks again. Limit read-ahead between positions.
          maxBufferLength: 1,
          maxMaxBufferLength: 1,
          enableWorker: false,
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else {
        video.src = url;
      }
    });
  }

  function startCycling() {
    if (cycleTimerRef.current) return;
    let idx = 0;
    cycleTimerRef.current = window.setInterval(() => {
      if (framesRef.current.length === 0) return;
      const prevIdx = idx;
      idx = (idx + 1) % framesRef.current.length;
      setPrevFrameUrl(framesRef.current[prevIdx]);
      setFrameUrl(framesRef.current[idx]);
      setFrameIndex(idx);
    }, FRAME_CYCLE_MS);
  }

  function stopCycling() {
    if (cycleTimerRef.current) {
      clearInterval(cycleTimerRef.current);
      cycleTimerRef.current = null;
    }
    setFrameIndex(0);
  }

  React.useEffect(() => {
    return () => {
      stopCycling();
      framesRef.current = [];
    };
  }, []);

  const totalFrames = framesRef.current.length || PREVIEW_POSITIONS.length;
  const progress = totalFrames > 0 ? (frameIndex + 1) / totalFrames : 0;
  return { current: frameUrl, previous: prevFrameUrl, frameIndex, progress };
}
