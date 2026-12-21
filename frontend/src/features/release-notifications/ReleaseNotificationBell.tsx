import BellIcon from '@mingcute/react/core-regular/notification';
import { useEffect, useRef, useState } from 'react';

export function ReleaseNotificationBell({
  desktop,
  count,
  latestId,
  expanded,
  onClick,
}: {
  desktop?: boolean;
  count: number;
  latestId: string | null | undefined;
  expanded: boolean;
  onClick: () => void;
}) {
  const previous = useRef<string | null | undefined>(undefined);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (latestId === undefined) return;
    if (previous.current !== undefined && latestId && previous.current !== latestId && count > 0) {
      setFlash(latestId);
    }
    previous.current = latestId;
  }, [latestId, count]);

  return (
    <button
      type="button"
      aria-label={count ? `Уведомления, непрочитанных: ${count}` : 'Уведомления'}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      data-hint="Уведомления"
      onClick={onClick}
      className={
        desktop
          ? 'group absolute -top-6 -right-4 z-10 grid size-10 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-action'
          : 'relative grid size-12 shrink-0 place-items-center rounded-control border border-navigation-border bg-background text-text-primary transition-colors duration-200 ease-out hover:border-watermark/70 hover:bg-navigation-active focus-visible:outline-2 focus-visible:outline-action motion-reduce:transition-none'
      }
    >
      <span
        className={
          desktop
            ? 'relative grid size-7 place-items-center rounded-full border border-navigation-border bg-popover text-text-primary shadow-sm transition-colors duration-200 ease-out group-hover:border-watermark/70 group-hover:bg-navigation-active motion-reduce:transition-none'
            : 'relative grid size-6 place-items-center'
        }
      >
        {flash && count > 0 && (
          <span
            key={flash}
            aria-hidden="true"
            className="release-notifications-flash pointer-events-none absolute inset-0 rounded-full bg-watermark/40 opacity-0"
          />
        )}
        <BellIcon aria-hidden="true" className={desktop ? 'size-4' : 'size-5'} />
        {count > 0 && (
          <span className="absolute top-0 right-0 size-2 rounded-full bg-error ring-2 ring-popover" />
        )}
      </span>
    </button>
  );
}
