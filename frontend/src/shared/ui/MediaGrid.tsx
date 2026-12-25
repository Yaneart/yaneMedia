import { Children, type ComponentPropsWithRef } from 'react';
import { VirtualGrid } from './VirtualGrid';

export type MediaGridProps = ComponentPropsWithRef<'div'> & { virtualized?: boolean };

// Two desktop rows already fit within the virtualizer's overscan.
const smallGridLimit = 12;

export function MediaGrid({ className = '', virtualized = false, ...props }: MediaGridProps) {
  return (
    <VirtualGrid
      measureBeforeRendering
      enabled={virtualized && Children.count(props.children) > smallGridLimit}
      className={[
        'grid grid-cols-2 gap-x-4 gap-y-6',
        'lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6',
        className,
      ].join(' ')}
      {...props}
    />
  );
}
