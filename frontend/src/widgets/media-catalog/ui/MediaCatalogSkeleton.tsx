import { ContentRow, Skeleton, YaneMark, YaneMarkField } from '@/shared';

export function MediaCatalogSkeleton({ title }: { title: string }) {
  return (
    <section aria-busy="true" className="space-y-5 sm:space-y-8">
      <div className="relative isolate overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-1.5 shadow-surface sm:p-3">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-card"
        >
          <YaneMarkField />
          <YaneMark className="absolute -top-20 -right-12 hidden size-80 rotate-12 text-watermark opacity-watermark sm:block" />
        </div>
        <div
          aria-hidden="true"
          className={[
            'relative z-10 grid rounded-card border border-context-border/80 bg-surface/35',
            'px-3 py-3 sm:px-7 sm:py-7',
            'lg:grid-cols-[minmax(10rem,0.65fr)_minmax(0,1.35fr)]',
            'lg:items-center lg:gap-4 lg:px-10 lg:py-8 xl:gap-10 wide:media-search-columns',
          ].join(' ')}
        >
          <div>
            <Skeleton className="h-[1lh] w-32 text-xs sm:text-caption" />
            <Skeleton className="mt-1 h-[1lh] w-40 text-2xl sm:mt-2 sm:text-3xl" />
            <Skeleton className="mt-1 h-[1lh] w-2/3 text-sm sm:mt-2 sm:text-body lg:max-xl:h-[2lh]" />
          </div>
          <div className="mt-2.5 min-w-0 sm:mt-5 lg:mt-0">
            <Skeleton className="h-11 w-full wide:h-12" />
            <Skeleton className="mt-2 h-9 w-full sm:hidden" />
            <div className="mt-3 hidden grid-cols-4 gap-2 sm:grid lg:max-xl:gap-1">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-9" />
              ))}
            </div>
          </div>
        </div>
      </div>

      <MediaCatalogRowsSkeleton title={title} />
    </section>
  );
}

export function MediaCatalogRowsSkeleton({ title }: { title: string }) {
  return (
    <div aria-busy="true" className="space-y-8">
      <p role="status" className="sr-only">
        Загружаем каталог «{title}»
      </p>

      {[0, 1, 2].map((row) => (
        <div key={row} aria-hidden="true">
          <Skeleton className="mb-4 h-7 w-48" />

          <ContentRow>
            {[0, 1, 2, 3, 4, 5].map((card) => (
              <div key={card}>
                <Skeleton className="aspect-2/3 rounded-card" />
                <Skeleton className="mt-2 h-5 w-3/4" />
                <Skeleton className="mt-2 h-4 w-1/3" />
              </div>
            ))}
          </ContentRow>
        </div>
      ))}
    </div>
  );
}
