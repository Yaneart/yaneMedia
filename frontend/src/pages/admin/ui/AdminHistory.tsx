import { useInfiniteQuery } from '@tanstack/react-query';
import { getModerationEvents } from '@/entities/moderation/api/moderationWorkspaceApi';
import {
  formatModerationDate,
  formatModerationDetail,
  moderationActionLabels,
} from '@/entities/moderation/model/moderationPresentation';
import { Button, Feedback, HistoryIcon, LoadingState } from '@/shared';
import { CheckIcon } from '@/shared/ui/Icons';
import { AdminEmptyState } from './AdminEmptyState';
import { adminQueryKey, panelClass, sectionHeadingClass } from '../model/adminWorkspace';

export function AdminHistory({ accountKey, userId }: { accountKey: string; userId?: string }) {
  const query = useInfiniteQuery({
    queryKey: [...adminQueryKey(accountKey), 'history', userId ?? 'all'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => getModerationEvents(pageParam, signal, userId),
    getNextPageParam: (page) => page.nextOffset,
  });
  const events = query.data?.pages.flatMap((page) => page.items) ?? [];
  const Heading = userId ? 'h3' : 'h2';
  return (
    <section className={panelClass}>
      <Heading className={sectionHeadingClass}>
        {userId ? 'История модерации пользователя' : 'Журнал модерации'}
      </Heading>
      {query.isPending && <LoadingState label="Загружаем журнал…" />}
      {query.isError && (
        <Feedback
          tone="error"
          actions={
            <Button size="small" variant="ghost" onClick={() => void query.refetch()}>
              Повторить
            </Button>
          }
        >
          Не удалось загрузить журнал.
        </Feedback>
      )}
      {query.isSuccess && !events.length && (
        <AdminEmptyState icon={<HistoryIcon className="size-5" />}>
          Записей пока нет
        </AdminEmptyState>
      )}
      {events.length > 0 && (
        <ul className="divide-y divide-context-border/65 rounded-card border border-context-border/80 bg-surface/55">
          {events.map((event) => {
            const detail = formatModerationDetail(event.action, event.detail);
            return (
              <li key={event.id} className="flex min-w-0 items-start gap-2.5 p-3 sm:gap-3 sm:px-4">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text">
                  {event.action.endsWith('_restore') ? (
                    <CheckIcon aria-hidden="true" className="size-4" />
                  ) : (
                    <HistoryIcon aria-hidden="true" className="size-4" />
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                    <p className="wrap-anywhere font-semibold text-text-primary">
                      {moderationActionLabels[event.action] ?? event.action}
                    </p>
                    <time dateTime={event.createdAt} className="text-caption text-text-secondary">
                      {formatModerationDate(event.createdAt)}
                    </time>
                  </div>
                  <p className="wrap-anywhere text-caption text-text-secondary">
                    {[
                      event.administrator && `Админ @${event.administrator}`,
                      event.subject && !userId && `Пользователь @${event.subject}`,
                      detail,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="max-w-prose whitespace-pre-wrap wrap-anywhere text-sm text-text-primary">
                    {event.decision}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          size="small"
          variant="secondary"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? 'Загружаем…' : 'Показать ещё'}
        </Button>
      )}
    </section>
  );
}
