import type { Ref } from 'react';
import qr from './cloudtips-qr.svg';

export function SupportCard({
  ref,
  onClick,
  open,
}: {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  open: boolean;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onClick}
      className="mb-2 flex w-full shrink-0 flex-col items-center gap-2 rounded-control bg-transparent p-2 text-center text-sm font-semibold text-text-secondary shadow-[0_0_12px_color-mix(in_srgb,var(--theme-watermark)_30%,transparent)] outline-1 outline-watermark/60 transition-[color,outline-color,box-shadow] hover:text-text-primary hover:shadow-[0_0_16px_color-mix(in_srgb,var(--theme-watermark)_60%,transparent)] hover:outline-accent-text focus-visible:text-text-primary focus-visible:outline-2 focus-visible:outline-accent-text aria-expanded:opacity-0 motion-reduce:transition-none"
    >
      <span>Поддержать проект</span>
      <img src={qr} alt="" width={64} height={64} className="size-16 shrink-0 rounded-sm" />
    </button>
  );
}
