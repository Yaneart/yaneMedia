import { MediaGrid } from './MediaGrid';
import { Skeleton } from './Skeleton';
import { YaneMark, YaneMarkField } from './YaneMark';

export type SocialPageSkeletonProps = {
  variant: 'private-profile' | 'public-profile' | 'review';
};

function ProfileHeaderSkeleton({ publicPage = false }: { publicPage?: boolean }) {
  return (
    <div className="overflow-hidden rounded-card border border-context-border bg-surface/75">
      <Skeleton className="h-14 rounded-none sm:h-20" />
      <div className="grid gap-3 px-4 pb-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-5 sm:px-6 sm:pb-5 lg:grid-cols-[auto_minmax(0,1fr)_auto] wide:px-8">
        <Skeleton className="relative -mt-7 size-20 rounded-full sm:-mt-9 sm:size-28 wide:size-32" />
        <div className="min-w-0 space-y-2 sm:pt-3">
          <Skeleton className="h-8 w-3/5 max-w-64 rounded-control" />
          <Skeleton className="h-4 w-32 rounded-pill" />
        </div>
        <Skeleton className="h-11 w-44 rounded-control sm:col-start-2 lg:col-start-3 lg:mt-4" />
        <div
          className={`grid gap-2 border-t border-context-border/60 pt-3 sm:col-span-full ${publicPage ? 'grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'}`}
        >
          {Array.from({ length: publicPage ? 4 : 3 }, (_, index) => (
            <Skeleton key={index} className="h-10 rounded-control sm:h-16" />
          ))}
        </div>
      </div>
    </div>
  );
}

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
          <ProfileHeaderSkeleton />
          <div className="grid items-start gap-3 xl:grid-cols-2 wide:gap-5">
            <div className="grid min-w-0 gap-3 wide:gap-5">
              <div className="rounded-card border border-border bg-surface/40 p-3 sm:p-4 wide:p-5">
                <Skeleton className="h-7 w-40 rounded-control" />
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <Skeleton className="h-12 rounded-control" />
                  <Skeleton className="h-12 rounded-control" />
                </div>
              </div>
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
            </div>
            <div className="grid min-w-0 gap-3 wide:gap-5">
              {[1, 2].map((rows) => (
                <div
                  key={rows}
                  className="rounded-card border border-border bg-surface/40 p-3 wide:p-5"
                >
                  <Skeleton className="h-6 w-44 rounded-control" />
                  {Array.from({ length: rows }, (_, index) => (
                    <Skeleton key={index} className="mt-2 h-11 rounded-control" />
                  ))}
                </div>
              ))}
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
          <ProfileHeaderSkeleton publicPage />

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
