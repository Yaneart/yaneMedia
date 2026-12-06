import { useSearchParams } from 'react-router';
import { Skeleton } from '@/shared';
import { PlaybackAdsFormSkeleton } from '@/pages/profile/ui/PlaybackAdsSkeletons';
import {
  adminTabs,
  getAdminTab,
  panelClass,
  workspaceClass,
  workspaceGridClass,
  workspaceHeaderClass,
  workspaceNavClass,
} from '../model/adminWorkspace';
import './admin.css';

const placeholderRows = [0, 1, 2];

export function AdminModerationSkeleton({ mode }: { mode: 'reports' | 'hidden' }) {
  return (
    <section
      aria-label={mode === 'reports' ? 'Загружаем жалобы' : 'Загружаем скрытые публикации'}
      aria-busy="true"
      className="space-y-4"
    >
      {placeholderRows.map((row) => (
        <div
          key={row}
          className={`grid min-w-0 gap-x-5 gap-y-3 rounded-card border border-context-border/80 bg-surface-elevated/45 p-3 sm:p-4 wide:p-5 ${mode === 'reports' ? 'xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]' : 'sm:grid-cols-[minmax(0,1fr)_auto]'}`}
        >
          <div className="min-w-0 space-y-2">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-5 w-3/5" />
            <Skeleton className="h-14 rounded-control" />
          </div>
          {mode === 'reports' ? (
            <div className="space-y-3 rounded-control border border-context-border/70 p-2.5">
              <Skeleton className="h-4 w-1/2" />
              <div className="grid grid-cols-3 gap-2">
                {placeholderRows.map((action) => (
                  <Skeleton key={action} className="h-11 rounded-control" />
                ))}
              </div>
            </div>
          ) : (
            <Skeleton className="h-10 w-36 rounded-control" />
          )}
        </div>
      ))}
    </section>
  );
}

export function AdminHistorySkeleton() {
  return (
    <section
      aria-label="Загружаем журнал"
      aria-busy="true"
      className="divide-y divide-context-border/65 rounded-card border border-context-border/80 bg-surface/55"
    >
      {placeholderRows.map((row) => (
        <div key={row} className="flex gap-2.5 p-4 sm:gap-4 sm:p-5">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-5 w-2/5" />
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-5 w-4/5" />
          </div>
        </div>
      ))}
    </section>
  );
}

export function AdminUserSkeleton() {
  return (
    <section aria-label="Загружаем пользователя" aria-busy="true" className={panelClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <Skeleton className="size-14 shrink-0 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-6 w-28 sm:w-40" />
            <Skeleton className="h-4 w-24" />
          </div>
        </div>
        <Skeleton className="h-11 w-36 rounded-control" />
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <Skeleton className="h-28 rounded-control" />
        <Skeleton className="h-28 rounded-control" />
      </div>
    </section>
  );
}

export function AdminPageSkeleton() {
  const [params] = useSearchParams();
  const tab = getAdminTab(params.get('tab'));
  return (
    <section aria-label="Загружаем админку" aria-busy="true" className={workspaceClass}>
      <div className={workspaceHeaderClass}>
        <div className="flex items-center gap-3 sm:gap-4">
          <Skeleton className="size-11 rounded-control sm:size-14" />
          <Skeleton className="h-8 w-24 sm:h-10 sm:w-36" />
        </div>
        <Skeleton className="h-11 w-28 rounded-control sm:w-32" />
      </div>
      <div className={workspaceGridClass}>
        <div className={workspaceNavClass}>
          {adminTabs.map((item) => (
            <Skeleton key={item} className="h-12 rounded-control" />
          ))}
        </div>
        <div className={panelClass}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Skeleton className={`h-7 sm:h-8 ${tab === 'hidden' ? 'w-52' : 'w-36'}`} />
            {tab === 'reports' && <Skeleton className="h-13 w-full rounded-control sm:w-72" />}
          </div>
          {(tab === 'reports' || tab === 'hidden') && <AdminModerationSkeleton mode={tab} />}
          {(tab === 'history' || tab === 'requests') && <AdminHistorySkeleton />}
          {tab === 'users' && <Skeleton className="h-12 rounded-control" />}
          {tab === 'users' && params.get('user') && <AdminUserSkeleton />}
          {tab === 'ads' && <PlaybackAdsFormSkeleton />}
        </div>
      </div>
    </section>
  );
}
