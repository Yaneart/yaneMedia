import type { ComponentPropsWithRef } from 'react';

export type SkeletonProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  radius?: 'overlay' | 'card';
  tone?: 'skeleton' | 'control';
};

export function Skeleton({
  className = '',
  radius = 'overlay',
  tone = 'skeleton',
  ...props
}: SkeletonProps) {
  return (
    <div
      {...props}
      aria-hidden
      className={[
        'animate-pulse motion-reduce:animate-none',
        radius === 'card' ? 'rounded-card' : 'rounded-overlay',
        tone === 'control' ? 'bg-control' : 'bg-skeleton',
        className,
      ].join(' ')}
    />
  );
}
