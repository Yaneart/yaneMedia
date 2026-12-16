import { useEffect, useMemo, useState } from 'react';
import { postRoom, type Room, type ViewerStatus } from './useRooms';

export function useViewerStatus(
  room: Room | undefined,
  fallback: ViewerStatus,
  sourceKey?: string,
) {
  const id = room?.id,
    generation = room?.generation;
  const sample = useMemo(
    () => ({ id, generation, sourceKey, value: fallback, at: 0 }),
    [id, generation, fallback, sourceKey],
  );
  const [start, setStart] = useState<{ sample: typeof sample; play: () => void }>();
  useEffect(() => {
    if (!id) return;
    let busy = false,
      last: ViewerStatus | undefined,
      sent = 0;
    function tick() {
      const now = Date.now();
      const status = now - sample.at < 1500 ? sample.value : fallback;
      if (busy || ((status === last || !last) && now - sent < 3000)) return;
      busy = true;
      sent = now;
      void postRoom('/' + id + '/status', { generation, status })
        .then(() => {
          last = status;
        })
        .catch(() => {
          last = undefined;
        })
        .finally(() => {
          busy = false;
        });
    }
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [id, generation, sample, fallback]);
  return {
    status(value: ViewerStatus) {
      sample.value = value;
      sample.at = Date.now();
    },
    requestStart(play?: () => void) {
      setStart(play ? { sample, play } : undefined);
    },
    start: start?.sample === sample ? start.play : undefined,
  };
}
