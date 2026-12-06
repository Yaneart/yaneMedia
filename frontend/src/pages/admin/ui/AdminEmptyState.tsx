import type { ReactNode } from 'react';

export function AdminEmptyState({ children, icon }: { children: ReactNode; icon: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-2 rounded-control border border-dashed border-context-border bg-surface/35 px-3 py-8 text-center sm:py-10">
      <span
        aria-hidden="true"
        className="grid size-10 place-items-center rounded-full bg-watermark/10 text-accent-text"
      >
        {icon}
      </span>
      <p className="text-sm font-semibold text-text-secondary">{children}</p>
    </div>
  );
}
