import { useEffect, useState } from 'react';

// The final retry also covers a full minute of provider cooldown.
const retryDelays = [5_000, 15_000, 45_000];

export function usePosterRetry(url?: string) {
  const [failure, setFailure] = useState<{ url: string; count: number; waiting: boolean }>();
  const current = failure?.url === url ? failure : undefined;

  useEffect(() => {
    if (!current?.waiting) return;
    const retry = () => setFailure({ ...current, waiting: false });
    const delay = retryDelays[current.count - 1];
    const timer = delay === undefined ? undefined : window.setTimeout(retry, delay);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [current]);

  return {
    failed: current?.waiting ?? false,
    onFailure: () => {
      if (url) setFailure({ url, count: (current?.count ?? 0) + 1, waiting: true });
    },
  };
}
