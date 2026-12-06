import type { ReactNode } from 'react';
import { YaneMark } from './YaneMark';

const watermarks = [
  '-left-8 top-20 size-44 rotate-[22deg] opacity-[0.28]',
  'left-[18%] top-[13rem] size-24 -rotate-[28deg] opacity-[0.24]',
  'left-[42%] -top-10 size-56 rotate-[138deg] opacity-[0.26]',
  'left-[68%] top-28 size-32 rotate-[35deg] opacity-[0.27]',
  '-right-12 top-[18rem] size-56 -rotate-[20deg] opacity-[0.3]',
  'left-[7%] top-[36rem] size-28 rotate-[142deg] opacity-[0.22]',
  'left-[35%] top-[43rem] size-40 rotate-[28deg] opacity-[0.25]',
  'left-[59%] top-[34rem] size-24 -rotate-[18deg] opacity-[0.22]',
  'left-[84%] top-[49rem] size-40 rotate-[145deg] opacity-[0.28]',
  '-left-10 top-[60rem] size-48 -rotate-[26deg] opacity-[0.25]',
  'left-[25%] top-[70rem] size-40 rotate-[24deg] opacity-[0.28]',
  'left-[52%] top-[80rem] size-28 rotate-[138deg] opacity-[0.24]',
  'left-[73%] top-[90rem] size-52 -rotate-[24deg] opacity-[0.28]',
];

export function AccountSurface({ children }: { children: ReactNode }) {
  return (
    <section className="relative isolate profile-page-layout mx-auto overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-2 shadow-surface sm:p-3 wide:p-4">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        {watermarks.map((className) => (
          <YaneMark key={className} className={`absolute text-watermark ${className}`} />
        ))}
        <div className="absolute inset-0 bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32" />
      </div>
      <div className="relative z-10 space-y-4 wide:space-y-5">{children}</div>
    </section>
  );
}
