import type { ReactNode } from 'react';

export function AdminEmptyState({ children, icon }: { children: ReactNode; icon: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-card border border-dashed border-context-border bg-surface/35 px-4 py-10 text-center sm:py-14">
      <span
        aria-hidden="true"
        className="grid size-12 place-items-center rounded-full bg-watermark/10 text-accent-text"
      >
        {icon}
      </span>
      <p className="text-base font-semibold text-text-secondary">{children}</p>
    </div>
  );
}
