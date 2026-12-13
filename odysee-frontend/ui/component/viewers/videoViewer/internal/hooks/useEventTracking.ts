import { useEffect } from 'react';
import Player from '../player';
import analytics from 'analytics';
import { recordView } from 'util/views';

const VIEW_MS = 30_000;

export default function useEventTracking(claimId, embedded, isLivestreamClaim, claimRewards) {
  const media = Player.useMedia();

  useEffect(() => {
    if (!media || !claimId) return;

    let started = false;
    let sent = false;
    let played = 0;
    let since: number | undefined;

    function playing() {
      if (!started) {
        started = true;
        analytics.event.playerVideoStarted(embedded);
        claimRewards?.();
      }
      since ??= performance.now();
    }

    // Measure playing time independently of the seek position.
    function update() {
      if (since === undefined || sent || isLivestreamClaim) return;
      const now = performance.now();
      played += now - since;
      since = now;
      if (played >= VIEW_MS) {
        sent = true;
        if (analytics.enabled) void recordView(claimId).catch(() => {});
      }
    }

    function stop() {
      update();
      since = undefined;
    }

    function ended() {
      stop();
      started = false;
      sent = false;
      played = 0;
    }

    media.addEventListener('playing', playing);
    media.addEventListener('timeupdate', update);
    media.addEventListener('seeking', stop);
    media.addEventListener('waiting', stop);
    media.addEventListener('pause', stop);
    media.addEventListener('ended', ended);

    return () => {
      media.removeEventListener('playing', playing);
      media.removeEventListener('timeupdate', update);
      media.removeEventListener('seeking', stop);
      media.removeEventListener('waiting', stop);
      media.removeEventListener('pause', stop);
      media.removeEventListener('ended', ended);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media, claimId, isLivestreamClaim]);
}
