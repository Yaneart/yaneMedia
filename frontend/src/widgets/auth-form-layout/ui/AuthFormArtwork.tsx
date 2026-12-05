import { YaneMark } from '@/shared';
import type { ReactNode } from 'react';
import { authBackgroundMarks } from './authBackgroundMarks';

export function AuthFormBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
      {authBackgroundMarks.map((className) => (
        <YaneMark
          key={className}
          className={`absolute ${className} text-watermark opacity-watermark max-md:scale-75`}
        />
      ))}
    </div>
  );
}

export function AuthFormArtwork({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className={[
        'pointer-events-none overflow-hidden',
        'max-lg:absolute max-lg:inset-0 max-lg:bg-linear-to-bl max-lg:from-watermark/25 max-lg:via-surface-elevated max-lg:to-surface-elevated',
        'lg:relative lg:flex lg:min-h-[calc(var(--spacing)*136)] lg:flex-col lg:bg-linear-to-br lg:from-watermark/50 lg:via-surface lg:to-surface lg:p-10',
      ].join(' ')}
    >
      <YaneMark className="absolute -right-12 -top-14 size-56 rotate-[18deg] text-watermark opacity-[0.16] lg:-right-32 lg:-top-8 lg:size-[40rem]" />
      <YaneMark className="absolute -bottom-24 -left-24 hidden size-80 -rotate-[28deg] text-watermark opacity-10 lg:block" />

      <div className="relative mt-auto hidden max-w-sm lg:block">{children}</div>
    </div>
  );
}
