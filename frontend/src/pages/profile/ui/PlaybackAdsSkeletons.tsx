import { Skeleton } from '@/shared';

const cardClass =
  'space-y-3 rounded-control border border-context-border/80 bg-surface/55 p-3 sm:p-4';

export function PlaybackAdsFormSkeleton() {
  return (
    <section aria-label="Загружаем настройки рекламы" aria-busy="true" className="space-y-3">
      <div className={cardClass}>
        <Skeleton className="h-6 w-40" />
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Skeleton className="h-11 w-44 rounded-control" />
          <div className="grid w-full max-w-72 grid-cols-2 gap-2">
            <Skeleton className="h-16 rounded-control" />
            <Skeleton className="h-16 rounded-control" />
          </div>
        </div>
      </div>
      <div className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Skeleton className="h-6 w-20" />
          <div className="flex w-full max-w-72 gap-2">
            <Skeleton className="h-10 flex-1 rounded-control" />
            <Skeleton className="h-10 flex-1 rounded-control" />
          </div>
        </div>
        <Skeleton className="h-12 rounded-control" />
      </div>
      <Skeleton className="h-11 w-full rounded-control sm:w-48 wide:h-12" />
    </section>
  );
}

export function PlaybackAdsStatisticsSkeleton() {
  return (
    <section aria-label="Загружаем статистику" aria-busy="true" className="space-y-3">
      {[0, 1].map((row) => (
        <div
          key={row}
          className="grid grid-cols-2 items-center gap-2 rounded-control border border-context-border/80 p-3 xl:grid-cols-[minmax(0,2.8fr)_repeat(5,minmax(0,1fr))_7rem]"
        >
          <Skeleton className="h-9 w-full max-w-36" />
          {[0, 1, 2, 3, 4].map((cell) => (
            <Skeleton key={cell} className="h-6 w-3/4 max-w-16 xl:justify-self-center" />
          ))}
          <Skeleton className="col-span-full h-10 w-24 justify-self-end xl:col-span-1" />
        </div>
      ))}
    </section>
  );
}
