import { MediaGrid } from './MediaGrid';
import { Skeleton } from './Skeleton';
import { YaneMark, YaneMarkField } from './YaneMark';

export type SocialPageSkeletonProps = {
  variant: 'private-profile' | 'public-profile' | 'review';
};

export function SocialPageSkeleton({ variant }: SocialPageSkeletonProps) {
  const isReview = variant === 'review';
  const isPrivateProfile = variant === 'private-profile';

  if (isPrivateProfile) {
    return (
      <section
        aria-label="Загружаем страницу"
        aria-busy="true"
        className="relative isolate profile-page-layout mx-auto overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-2 shadow-surface sm:p-3 wide:p-4"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <YaneMark className="absolute -left-10 top-[8%] size-48 rotate-12 text-watermark opacity-[0.28]" />
          <YaneMark className="absolute left-[38%] top-[34%] size-40 -rotate-12 text-watermark opacity-[0.25]" />
          <YaneMark className="absolute -right-10 top-[16%] size-52 rotate-[24deg] text-watermark opacity-[0.3]" />
          <YaneMark className="absolute left-[68%] bottom-[6%] size-44 -rotate-[28deg] text-watermark opacity-[0.28]" />
        </div>
        <div className="relative z-10 space-y-3 wide:space-y-5">
          <div className="rounded-card border border-context-border/80 bg-surface/35 p-3 sm:p-4 wide:p-5">
            <div className="grid items-center gap-4 sm:grid-cols-[160px_minmax(0,1fr)] lg:grid-cols-[160px_minmax(0,1fr)_auto] wide:grid-cols-[calc(var(--spacing)*52)_minmax(0,1fr)_auto] wide:gap-6">
              <div>
                <Skeleton className="mx-auto size-28 rounded-full wide:size-36" />
                <Skeleton className="mt-3 h-9 rounded-control wide:h-11" />
                <Skeleton className="mt-1 h-8 rounded-control wide:h-11" />
              </div>
              <div className="min-w-0 flex-1">
                <Skeleton className="h-5 w-44 rounded-pill" />
                <Skeleton className="mt-2 h-9 w-3/5 max-w-lg rounded-control wide:h-12" />
                <Skeleton className="mt-1 h-5 w-36 rounded-pill" />
              </div>
              <Skeleton className="h-10 w-48 rounded-control sm:col-span-2 sm:justify-self-start lg:col-span-1 lg:justify-self-end wide:h-13 wide:w-64" />
            </div>
          </div>
          <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(320px,2fr)] wide:gap-5">
            <div className="grid min-w-0 gap-3 wide:gap-5">
              <div className="rounded-card border border-border bg-surface/40 p-3 sm:p-4 xl:p-5 wide:p-6">
                <Skeleton className="h-7 w-56 rounded-control wide:h-9" />
                <Skeleton className="mt-3 h-5 w-4/5 max-w-2xl rounded-pill" />
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <Skeleton className="h-20 rounded-control" />
                  <Skeleton className="h-20 rounded-control" />
                </div>
                <Skeleton className="mt-5 h-36 rounded-control" />
                <Skeleton className="mt-5 h-28 rounded-control" />
                <Skeleton className="mt-5 h-16 rounded-control" />
              </div>
              <div className="rounded-card border border-border bg-surface/40 p-3 sm:p-4 xl:p-5 wide:p-6">
                <Skeleton className="h-6 w-40 rounded-control" />
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  <Skeleton className="h-12 rounded-control sm:h-[4.5rem]" />
                  <Skeleton className="h-12 rounded-control sm:h-[4.5rem]" />
                  <Skeleton className="h-12 rounded-control sm:h-[4.5rem]" />
                </div>
              </div>
            </div>
            <div className="grid min-w-0 gap-3 wide:gap-5">
              <div className="rounded-card border border-border bg-surface/40 p-3 wide:p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Skeleton className="h-4 w-24 rounded-pill" />
                    <Skeleton className="mt-1 h-7 w-32 rounded-control" />
                  </div>
                  <Skeleton className="size-11 shrink-0 rounded-full" />
                </div>
                <Skeleton className="mt-3 h-[4.5rem] rounded-control" />
                <Skeleton className="mt-4 h-10 w-36 rounded-control" />
              </div>
              <div className="rounded-card border border-border bg-surface/40 p-3 wide:p-5">
                <Skeleton className="h-6 w-44 rounded-control" />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Skeleton className="h-12 rounded-control" />
                  <Skeleton className="h-12 rounded-control" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (isReview) {
    return (
      <section
        aria-label="Загружаем страницу"
        aria-busy="true"
        className="review-page-layout relative isolate mx-auto overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-2 shadow-surface sm:p-3"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <YaneMark className="absolute -left-10 top-12 size-48 rotate-[18deg] text-watermark opacity-[0.24]" />
          <YaneMark className="absolute left-[34%] -top-12 size-56 -rotate-[18deg] text-watermark opacity-[0.2]" />
          <YaneMark className="absolute -right-12 top-[32rem] size-56 -rotate-[20deg] text-watermark opacity-[0.24]" />
        </div>
        <div className="relative z-10 space-y-3">
          <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_calc(var(--spacing)*72)]">
            <div className="rounded-card border border-context-border/80 bg-surface/40 p-4 sm:p-6 lg:p-8">
              <Skeleton className="h-4 w-56 rounded-pill" />
              <Skeleton className="mt-3 h-10 w-3/4 max-w-3xl rounded-control" />
              <div className="mt-6 flex items-center gap-3">
                <Skeleton className="size-11 rounded-full" />
                <Skeleton className="h-10 w-48 rounded-control" />
                <Skeleton className="h-9 w-20 rounded-pill" />
              </div>
              <Skeleton className="mt-5 h-4 w-64 rounded-pill" />
              <Skeleton className="mt-8 h-72 rounded-control" />
              <Skeleton className="mt-6 h-10 w-52 rounded-control" />
            </div>
            <div className="rounded-card border border-context-border/80 bg-surface/40 p-3 sm:p-4">
              <Skeleton className="mx-auto aspect-2/3 max-w-48 rounded-control xl:max-w-none" />
              <Skeleton className="mt-3 h-6 w-4/5 rounded-control" />
              <Skeleton className="mt-2 h-4 w-3/5 rounded-pill" />
            </div>
          </div>
          <div className="rounded-card border border-context-border/80 bg-surface/40 p-4 sm:p-6 lg:p-8">
            <Skeleton className="h-8 w-52 rounded-control" />
            <Skeleton className="mt-2 h-4 w-40 rounded-pill" />
            <Skeleton className="mt-6 h-32 rounded-control" />
            <Skeleton className="mt-3 h-28 rounded-control" />
          </div>
        </div>
      </section>
    );
  }

  if (variant === 'public-profile') {
    return (
      <section
        aria-label="Загружаем страницу"
        aria-busy="true"
        className="relative isolate profile-page-layout mx-auto overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-2 shadow-surface sm:p-3 wide:p-4"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <YaneMarkField />
          <div className="absolute inset-0 bg-linear-to-br from-transparent via-transparent to-watermark/8" />
        </div>
        <div className="relative z-10 space-y-3 wide:space-y-5">
          <header className="rounded-card border border-context-border/80 bg-surface/35 p-3 sm:p-4 wide:p-5">
            <div className="grid items-center gap-4 sm:grid-cols-[112px_minmax(0,1fr)] lg:grid-cols-[128px_minmax(0,1fr)_auto] wide:grid-cols-[calc(var(--spacing)*36)_minmax(0,1fr)_auto] wide:gap-6">
              <Skeleton className="mx-auto size-24 rounded-full sm:size-28 lg:size-32 wide:size-36" />
              <div className="min-w-0">
                <Skeleton className="h-7 w-36 rounded-pill" />
                <Skeleton className="mt-2 h-12 w-3/5 max-w-lg rounded-control wide:h-14" />
                <Skeleton className="mt-1 h-5 w-36 rounded-pill" />
                <Skeleton className="mt-2 h-5 w-48 rounded-pill" />
                <Skeleton className="mt-3 h-4 w-48 rounded-pill" />
              </div>
              <Skeleton className="h-11 w-40 rounded-control sm:col-span-2 sm:justify-self-start lg:col-span-1 lg:justify-self-end" />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4 wide:mt-5 wide:gap-3">
              {Array.from({ length: 4 }, (_, index) => (
                <div
                  key={index}
                  className="rounded-control border border-context-border bg-surface-elevated/65 p-2.5"
                >
                  <Skeleton className="h-4 w-2/3 rounded-pill" />
                  <Skeleton className="mt-1 h-8 w-8 rounded-control" />
                </div>
              ))}
            </div>
          </header>

          <section className="overflow-hidden rounded-card border border-border bg-surface/40">
            <div className="flex gap-2 overflow-hidden border-b border-border/80 p-2">
              <Skeleton className="h-10 w-24 rounded-control bg-watermark/20 wide:h-12" />
              <Skeleton className="h-10 w-28 rounded-control wide:h-12" />
              <Skeleton className="h-10 w-24 rounded-control wide:h-12" />
            </div>
            <MediaGrid className="p-4 sm:p-6 wide:p-7">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="min-w-0">
                  <Skeleton className="aspect-2/3 rounded-card" />
                  <Skeleton className="mt-2 h-5 w-4/5 rounded-control" />
                  <Skeleton className="mt-2 h-4 w-2/5 rounded-control" />
                </div>
              ))}
            </MediaGrid>
          </section>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Загружаем страницу"
      aria-busy="true"
      className="mx-auto max-w-[1600px] rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-2 shadow-surface sm:p-3"
    >
      <div className="rounded-card border border-context-border/80 bg-surface/35 p-3 sm:p-4">
        <div className="flex flex-col items-start gap-4 sm:flex-row">
          <Skeleton className="size-20 shrink-0 rounded-full sm:size-28" />
          <div className="min-w-0 flex-1">
            <Skeleton className="h-4 w-24 rounded-pill" />
            <Skeleton className="mt-3 h-8 w-3/5 max-w-md rounded-control" />
            <Skeleton className="mt-3 h-4 w-2/5 max-w-xs rounded-pill" />
          </div>
        </div>
        <Skeleton className="mt-8 h-20 w-full rounded-control" />
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-20 rounded-control" />
          <Skeleton className="h-20 rounded-control" />
          <Skeleton className="h-20 rounded-control" />
        </div>
      </div>
    </section>
  );
}
