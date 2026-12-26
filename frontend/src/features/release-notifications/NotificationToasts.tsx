import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import { Button, CloseIcon, YaneMark } from '@/shared';
import { NoticeSender } from '@/shared/ui/Notification';

type Notice = {
  id: string;
  title: string;
  detail?: string;
  path: string;
  sender?: { displayName: string; handle: string; avatarUrl: string | null };
};

function Toast({
  notice,
  dismiss,
  openInbox,
}: {
  notice: Notice;
  dismiss: (id: string) => void;
  openInbox: () => void;
}) {
  const navigate = useNavigate();
  const [paused, setPaused] = useState(false);
  const { id, title, sender, detail, path } = notice;
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(id), 7000);
    return () => window.clearTimeout(timer);
  }, [id, paused, dismiss]);
  return (
    <li
      className="room-notice pointer-events-auto relative rounded-card border border-context-border bg-popover text-sm text-text-primary shadow-xl"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={(event) => setPaused(event.currentTarget.matches(':focus-within'))}
      onFocus={() => setPaused(true)}
      onBlur={(event) => setPaused(event.currentTarget.matches(':hover'))}
      onKeyDown={(event) => {
        if (event.key === 'Escape') dismiss(id);
      }}
    >
      <div className="space-y-2 p-4 pr-12 wrap-anywhere">
        <div className="flex items-center gap-2 font-semibold text-accent-text">
          <YaneMark className="size-6 shrink-0 text-watermark" />
          <button
            type="button"
            className="line-clamp-2 text-left after:absolute after:inset-0 after:rounded-card focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-action"
            onClick={() => {
              dismiss(id);
              if (path === '/#notifications') openInbox();
              else void navigate(path);
            }}
          >
            {title}
          </button>
        </div>
        {sender && (
          <NoticeSender sender={{ ...sender, avatarUrl: mapAvatarUrl(sender.avatarUrl) }} />
        )}
        {detail && <p className="line-clamp-2">{detail}</p>}
      </div>
      <Button
        className="absolute top-2 right-2"
        variant="ghost"
        size="small"
        iconOnly
        aria-label="Закрыть уведомление"
        onClick={() => dismiss(id)}
      >
        <CloseIcon className="size-5" aria-hidden />
      </Button>
    </li>
  );
}

export function NotificationToasts({
  accountKey,
  openInbox,
}: {
  accountKey: string;
  openInbox: () => void;
}) {
  const [items, setItems] = useState<Notice[]>([]);
  const dismiss = useCallback(
    (id: string) => setItems((old) => old.filter((item) => item.id !== id)),
    [],
  );
  useEffect(() => {
    function receive(event: Event) {
      const { detail } = event as CustomEvent<{ accountKey: string; notice: Notice }>;
      if (detail.accountKey !== accountKey || document.hidden) return;
      setItems((old) =>
        old.some((item) => item.id === detail.notice.id)
          ? old
          : [detail.notice, ...old].slice(0, 3),
      );
    }
    window.addEventListener('yane-notice', receive);
    return () => window.removeEventListener('yane-notice', receive);
  }, [accountKey]);
  return (
    <ul
      aria-live="polite"
      aria-label="Новые уведомления"
      className="pointer-events-none fixed top-[max(1rem,env(safe-area-inset-top))] right-3 z-50 grid w-[min(23rem,calc(100%-1.5rem))] gap-2 sm:right-5"
    >
      {items.map((item) => (
        <Toast key={item.id} notice={item} dismiss={dismiss} openInbox={openInbox} />
      ))}
    </ul>
  );
}
