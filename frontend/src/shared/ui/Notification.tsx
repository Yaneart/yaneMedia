import type { ReactNode } from 'react';

export function NoticeSender({
  sender,
  time,
}: {
  sender: { displayName: string; handle: string; avatarUrl?: string | null };
  time?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <span
        aria-hidden
        className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 text-lg font-semibold text-accent-text"
      >
        {sender.avatarUrl ? (
          <img className="size-full object-cover" alt="" src={sender.avatarUrl} />
        ) : (
          Array.from(sender.displayName)[0]
        )}
      </span>
      <div className="min-w-0 flex-1">
        <strong className="block text-base">{sender.displayName}</strong>
        <span className="text-text-secondary">@{sender.handle}</span>
      </div>
      {time}
    </div>
  );
}
