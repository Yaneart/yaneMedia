import { useEffect, useRef } from 'react';

// Send only an invalidation signal. Each tab reads its own authenticated inbox.
export function useInboxSync(
  kind: 'releases' | 'replies',
  refetch: () => Promise<unknown>,
  enabled = true,
) {
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === 'undefined') return;
    const inbox = new BroadcastChannel('yanemedia:inbox:' + kind);
    channel.current = inbox;
    inbox.onmessage = () => void refetch();
    return () => {
      channel.current = null;
      inbox.close();
    };
  }, [enabled, kind, refetch]);

  return () => {
    channel.current?.postMessage('refresh');
    return refetch();
  };
}
