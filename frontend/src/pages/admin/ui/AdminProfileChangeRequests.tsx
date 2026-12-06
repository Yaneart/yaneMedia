import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { getAdminProfileChangeRequests } from '@/entities/moderation/api/moderationWorkspaceApi';
import {
  formatModerationDate,
  profileFieldLabels,
} from '@/entities/moderation/model/moderationPresentation';
import { ArrowRightIcon, Button, CommentIcon, Feedback, Spinner } from '@/shared';
import {
  adminLinkFocusClass,
  adminQueryKey,
  panelClass,
  sectionHeadingClass,
} from '../model/adminWorkspace';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminHistorySkeleton } from './AdminSkeletons';

export function AdminProfileChangeRequests({ accountKey }: { accountKey: string }) {
  const query = useInfiniteQuery({
    queryKey: [...adminQueryKey(accountKey), 'profile-change-requests'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => getAdminProfileChangeRequests(pageParam, signal),
    getNextPageParam: (page) => page.nextOffset,
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
  });
  const requests = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section className={panelClass}>
      <h2 className={sectionHeadingClass}>Заявки на смену имени и ID</h2>
      {query.isPending && <AdminHistorySkeleton />}
      {query.isError && (
        <Feedback
          tone="error"
          actions={
            <Button variant="ghost" onClick={() => void query.refetch()}>
              Повторить
            </Button>
          }
        >
          Не удалось загрузить заявки.
        </Feedback>
      )}
      {query.isSuccess && requests.length === 0 && (
        <AdminEmptyState icon={<CommentIcon className="size-5" />}>
          Нет заявок на рассмотрении
        </AdminEmptyState>
      )}
      {requests.length > 0 && (
        <ul className="grid gap-3 xl:grid-cols-2">
          {requests.map((request) => (
            <li
              key={request.id}
              className="min-w-0 space-y-3 rounded-control border border-context-border bg-surface-elevated/55 p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 className="wrap-anywhere font-semibold text-text-primary">
                  {request.displayName}
                </h3>
                <time dateTime={request.createdAt} className="text-sm text-text-secondary">
                  {formatModerationDate(request.createdAt)}
                </time>
              </div>
              <p className="wrap-anywhere text-sm text-text-secondary">@{request.handle}</p>
              <p className="wrap-anywhere font-semibold text-text-primary">
                {profileFieldLabels[request.field]} → {request.field === 'handle' && '@'}
                {request.value}
              </p>
              <p className="wrap-anywhere whitespace-pre-wrap text-sm text-text-secondary">
                {request.reason}
              </p>
              <Link
                to={`?tab=users&${new URLSearchParams({ user: request.userId, request: request.id })}`}
                className={`inline-flex min-h-11 items-center gap-2 rounded-control border border-context-border px-3 text-sm font-semibold text-accent-text hover:bg-interactive-hover ${adminLinkFocusClass}`}
              >
                Рассмотреть в профиле <ArrowRightIcon aria-hidden="true" className="size-4" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          variant="secondary"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? (
            <Spinner size="small" label="Загружаем ещё заявки" />
          ) : (
            'Показать ещё'
          )}
        </Button>
      )}
    </section>
  );
}
