import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath, createReviewPath, routePaths } from '@/app/router/routes';
import { moderateContent } from '@/entities/moderation';
import {
  decideAdminReport,
  getAdminReports,
  getHiddenPublications,
} from '@/entities/moderation/api/moderationWorkspaceApi';
import type { AdminReport, ModerationPreview } from '@/entities/moderation/model/moderation';
import {
  formatModerationDate,
  reportReasonLabels,
  profileFieldLabels,
} from '@/entities/moderation/model/moderationPresentation';
import { ArrowRightIcon, Button, CommentIcon, Feedback, ShieldIcon, Spinner } from '@/shared';
import {
  adminLinkFocusClass,
  adminQueryKey,
  panelClass,
  sectionHeadingClass,
} from '../model/adminWorkspace';
import { API_BASE_URL } from '@/shared/api/apiConfig';
import { AdminDecision, type AdminDecisionRequest } from './AdminDecision';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminModerationSkeleton } from './AdminSkeletons';

const statuses = {
  open: 'Открытые',
  resolved: 'Закрытые',
  rejected: 'Отклонённые',
} as const;

const kindLabel = { review: 'Рецензия', comment: 'Комментарий', profile: 'Профиль' } as const;

function TargetPreview({
  preview,
  kind,
  archived = false,
  showVisibility = true,
}: {
  preview?: ModerationPreview;
  kind: AdminReport['target']['type'];
  archived?: boolean;
  showVisibility?: boolean;
}) {
  if (!preview)
    return (
      <div className="space-y-1">
        <p className="font-semibold text-text-primary">{kindLabel[kind]}</p>
        <p className="text-sm text-text-secondary">Материал недоступен.</p>
      </div>
    );
  const author = preview.authorUserId
    ? `${routePaths.admin}?tab=users&user=${preview.authorUserId}`
    : preview.handle
      ? createPublicProfilePath(preview.handle)
      : null;
  const context =
    preview.reviewId && (preview.visibility === 'published' || preview.kind === 'comment')
      ? createReviewPath(preview.reviewId)
      : preview.mediaRef
        ? `/media/${encodeURIComponent(preview.mediaRef)}`
        : null;

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-secondary">
        {!archived && <span className="font-semibold text-text-primary">{kindLabel[kind]}</span>}
        {archived && preview.handle && <span className="wrap-anywhere">@{preview.handle}</span>}
        {!archived && author && preview.handle && (
          <Link
            to={author}
            aria-label={preview.authorUserId ? `Модерация @${preview.handle}` : undefined}
            className={`wrap-anywhere font-bold text-accent-text hover:underline ${adminLinkFocusClass}`}
          >
            @{preview.handle}
          </Link>
        )}
        {!archived && showVisibility && preview.visibility !== 'published' && (
          <span>{preview.visibility === 'deleted' ? 'Удалено автором' : 'Скрыто модерацией'}</span>
        )}
      </div>
      {preview.title && (
        <p className="wrap-anywhere font-semibold text-text-primary">{preview.title}</p>
      )}
      {!!preview.avatarUrl && (
        <img
          src={new URL(preview.avatarUrl, API_BASE_URL).href}
          alt="Аватар профиля"
          className="size-14 rounded-control object-cover"
        />
      )}
      {preview.body && (
        <div className="max-h-60 overflow-auto rounded-control border border-context-border/70 bg-control/80 px-3 py-2.5">
          <p className="max-w-prose whitespace-pre-wrap wrap-anywhere text-base leading-relaxed text-text-primary">
            {preview.body}
          </p>
        </div>
      )}
      {!archived && context && (
        <Link
          to={context}
          className={`inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-accent-text hover:underline ${adminLinkFocusClass}`}
        >
          {preview.reviewId && (preview.visibility === 'published' || preview.kind === 'comment')
            ? 'Открыть рецензию'
            : 'Открыть произведение'}
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      )}
    </div>
  );
}

function reportTargetKey({ target }: AdminReport) {
  if (target.type === 'review') return target.reviewId;
  if (target.type === 'comment') return target.commentId;
  return `${target.userId}:${target.field ?? 'profile'}`;
}

function ReportGroup({
  reports,
  decide,
}: {
  reports: AdminReport[];
  decide: (request: AdminDecisionRequest) => void;
}) {
  const first = reports[0];
  const preview = first.preview ?? first.snapshot;
  const isHidden = first.preview?.visibility === 'moderation_hidden';
  const hideLabel = isHidden
    ? 'Закрыть все жалобы'
    : reports.length > 1
      ? 'Скрыть и закрыть жалобы'
      : 'Скрыть и закрыть';
  const useGroupAction = reports.length > 1 || !!isHidden;
  const canHide =
    first.status === 'open' &&
    first.target.type !== 'profile' &&
    first.preview &&
    first.preview.visibility !== 'deleted';
  const showInlineHide = canHide && !useGroupAction;
  const hideAndClose = () =>
    decide({
      title: isHidden
        ? 'Закрыть жалобы на скрытую публикацию?'
        : 'Скрыть публикацию и закрыть жалобы?',
      label: hideLabel,
      authorCanSee: !isHidden,
      description: isHidden
        ? 'Публикация останется скрытой. Все открытые жалобы на неё будут закрыты.'
        : 'Публикация исчезнет с сайта. Все открытые жалобы на неё будут закрыты.',
      success: isHidden ? 'Жалобы на публикацию закрыты.' : 'Публикация скрыта, жалобы закрыты.',
      run: (reason) => decideAdminReport(first.reportId, 'hide-and-resolve', reason),
    });
  return (
    <article className="grid min-w-0 gap-x-5 gap-y-3 rounded-card border border-context-border/80 bg-surface-elevated/45 p-3 sm:p-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] wide:p-5">
      <div className="min-w-0 space-y-2">
        {!first.preview && first.snapshot && (
          <p className="text-sm text-text-secondary">Материал на момент жалобы</p>
        )}
        <TargetPreview preview={preview} kind={first.target.type} />
        {first.status === 'open' && first.target.type === 'profile' && first.preview && (
          <Link
            to={`${routePaths.admin}?${new URLSearchParams({
              tab: 'users',
              user: first.target.userId,
              ...(first.target.field ? { field: first.target.field } : {}),
            })}`}
            className={`inline-flex min-h-11 w-fit items-center gap-1.5 rounded-control border border-context-border px-3 text-sm font-semibold text-accent-text hover:bg-interactive-hover ${adminLinkFocusClass}`}
          >
            К модерации профиля
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </Link>
        )}
      </div>
      <ul className="flex min-w-0 flex-col gap-2.5">
        {reports.map((report) => (
          <li
            key={report.reportId}
            className="flex min-w-0 flex-col gap-2 rounded-control border border-context-border/70 bg-surface-elevated/55 px-2.5 py-2.5 sm:px-3 xl:only:flex-1"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
              <p className="font-semibold text-text-primary">
                {reportReasonLabels[report.reason]}
                {report.target.type === 'profile' && report.target.field && (
                  <span className="text-text-secondary">
                    {' '}
                    · {profileFieldLabels[report.target.field]}
                  </span>
                )}
              </p>
              <time dateTime={report.createdAt} className="text-sm text-text-secondary">
                {formatModerationDate(report.createdAt)}
              </time>
            </div>
            {report.note && (
              <p className="whitespace-pre-wrap wrap-anywhere text-base">{report.note}</p>
            )}
            {report.snapshot &&
              report.preview &&
              (report.snapshot.body !== report.preview.body ||
                report.snapshot.title !== report.preview.title ||
                report.snapshot.handle !== report.preview.handle ||
                report.snapshot.avatarUrl !== report.preview.avatarUrl) && (
                <details className="text-sm">
                  <summary className={`cursor-pointer text-accent-text ${adminLinkFocusClass}`}>
                    На момент жалобы
                  </summary>
                  <div className="mt-2 border-t border-context-border pt-2">
                    <TargetPreview preview={report.snapshot} kind={report.target.type} archived />
                  </div>
                </details>
              )}
            {report.decision && (
              <div className="space-y-1 border-t border-context-border pt-2">
                <p className="text-sm font-semibold text-text-secondary">
                  Решение
                  {report.decidedAt && (
                    <>
                      {' '}
                      ·{' '}
                      <time dateTime={report.decidedAt}>
                        {formatModerationDate(report.decidedAt)}
                      </time>
                    </>
                  )}
                </p>
                <p className="whitespace-pre-wrap wrap-anywhere text-base text-text-primary">
                  {report.decision}
                </p>
              </div>
            )}
            {report.status === 'open' && (
              <div
                className={`mt-auto grid gap-1 border-t border-context-border/70 pt-2 sm:gap-2 [&>button]:min-h-11 [&>button]:px-1 [&>button]:py-1 [&>button]:text-sm [&>button]:leading-tight ${showInlineHide ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(min-content,1fr)]' : 'grid-cols-2'}`}
              >
                {showInlineHide && (
                  <Button size="custom" onClick={hideAndClose}>
                    {hideLabel}
                  </Button>
                )}
                <Button
                  size="custom"
                  variant="secondary"
                  aria-label="Закрыть жалобу"
                  onClick={() =>
                    decide({
                      title: 'Закрыть жалобу?',
                      label: 'Закрыть жалобу',
                      description:
                        'Статус жалобы изменится на «Закрыта». Видимость публикации и данные профиля сохранятся.',
                      success: 'Жалоба закрыта.',
                      run: (reason) => decideAdminReport(report.reportId, 'resolve', reason),
                    })
                  }
                >
                  Закрыть
                </Button>
                <Button
                  size="custom"
                  variant="ghost"
                  onClick={() =>
                    decide({
                      title: 'Отклонить жалобу?',
                      label: 'Отклонить',
                      description:
                        'Жалоба получит статус «Отклонена». Используйте это решение, если жалоба не подтвердилась.',
                      success: 'Жалоба отклонена.',
                      run: (reason) => decideAdminReport(report.reportId, 'reject', reason),
                    })
                  }
                >
                  Отклонить
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canHide && useGroupAction && (
        <div className="border-t border-context-border/70 pt-3 xl:col-span-full">
          <Button size="medium" className="min-h-11" onClick={hideAndClose}>
            {hideLabel}
          </Button>
        </div>
      )}
    </article>
  );
}

export function AdminModeration({
  accountKey,
  mode,
}: {
  accountKey: string;
  mode: 'reports' | 'hidden';
}) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const status =
    requested && Object.hasOwn(statuses, requested) ? (requested as AdminReport['status']) : 'open';
  const [decision, setDecision] = useState<AdminDecisionRequest | null>(null);
  const [notice, setNotice] = useState<{ status: AdminReport['status']; text: string } | null>(
    null,
  );
  const key = adminQueryKey(accountKey);
  const reports = useInfiniteQuery({
    queryKey: [...key, 'reports', status],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => getAdminReports(status, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor,
    enabled: mode === 'reports',
  });
  const hidden = useInfiniteQuery({
    queryKey: [...key, 'hidden'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => getHiddenPublications(pageParam, signal),
    getNextPageParam: (page) => page.nextOffset,
    enabled: mode === 'hidden',
  });
  const active = mode === 'reports' ? reports : hidden;
  const groups = new Map<string, AdminReport[]>();
  for (const page of reports.data?.pages ?? []) {
    for (const report of page.items) {
      const target = reportTargetKey(report);
      const group = groups.get(target);
      if (group) group.push(report);
      else groups.set(target, [report]);
    }
  }
  const hiddenItems = hidden.data?.pages.flatMap((page) => page.items) ?? [];
  const decide = (request: AdminDecisionRequest) => {
    setNotice(null);
    setDecision(request);
  };

  return (
    <section className={panelClass}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className={sectionHeadingClass}>
          {mode === 'reports' ? 'Жалобы' : 'Скрытые публикации'}
        </h2>
        {mode === 'reports' && (
          <div
            role="group"
            aria-label="Статус жалоб"
            className="flex w-full flex-wrap gap-1 rounded-control border border-context-border bg-surface/50 p-1 sm:w-fit"
          >
            {Object.entries(statuses).map(([value, label]) => (
              <Button
                key={value}
                size="custom"
                variant="bare"
                aria-pressed={status === value}
                className="min-h-11 flex-1 rounded-control px-2 text-sm text-text-secondary hover:bg-watermark/10 aria-pressed:bg-watermark/20 aria-pressed:text-accent-text sm:px-3"
                onClick={() => {
                  if (status === value) return;
                  setNotice(null);
                  setParams(value === 'open' ? {} : { status: value });
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
      </div>
      {notice?.status === status && <Feedback tone="success">{notice.text}</Feedback>}
      {active.isPending && <AdminModerationSkeleton mode={mode} />}
      {active.isError && (
        <Feedback
          tone="error"
          actions={
            <Button size="medium" variant="ghost" onClick={() => void active.refetch()}>
              Повторить
            </Button>
          }
        >
          Не удалось загрузить список.
        </Feedback>
      )}
      {active.isSuccess && (mode === 'reports' ? !groups.size : !hiddenItems.length) && (
        <AdminEmptyState
          icon={
            mode === 'reports' ? (
              <CommentIcon className="size-5" />
            ) : (
              <ShieldIcon className="size-5" />
            )
          }
        >
          {mode === 'hidden'
            ? 'Скрытых публикаций нет'
            : {
                open: 'Открытых жалоб нет',
                resolved: 'Закрытых жалоб нет',
                rejected: 'Отклонённых жалоб нет',
              }[status]}
        </AdminEmptyState>
      )}
      {mode === 'reports'
        ? [...groups].map(([target, group]) => (
            <ReportGroup key={target} reports={group} decide={decide} />
          ))
        : hiddenItems.map((preview) => (
            <article
              key={preview.id}
              className="flex min-w-0 flex-col gap-3 rounded-card border border-context-border/80 bg-surface-elevated/45 p-4 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:p-4"
            >
              <TargetPreview preview={preview} kind={preview.kind} showVisibility={false} />
              <Button
                size="medium"
                className="min-h-10 self-start"
                onClick={() =>
                  decide({
                    title: 'Вернуть публикацию?',
                    label: 'Восстановить',
                    description: 'Модерационное скрытие будет снято.',
                    success: 'Публикация восстановлена.',
                    authorCanSee: true,
                    run: (reason) =>
                      moderateContent({
                        target:
                          preview.kind === 'review'
                            ? { type: 'review', reviewId: preview.id }
                            : { type: 'comment', commentId: preview.id },
                        action: 'restore',
                        decision: reason,
                      }),
                  })
                }
              >
                Восстановить
              </Button>
            </article>
          ))}
      {active.hasNextPage && (
        <Button
          size="medium"
          variant="secondary"
          disabled={active.isFetchingNextPage}
          onClick={() => void active.fetchNextPage()}
        >
          {active.isFetchingNextPage ? (
            <Spinner size="small" label="Загружаем ещё записи" />
          ) : (
            'Показать ещё'
          )}
        </Button>
      )}
      {decision && (
        <AdminDecision
          request={decision}
          accountKey={accountKey}
          onClose={() => setDecision(null)}
          onSuccess={(text) => {
            setNotice({ status, text });
            setDecision(null);
          }}
        />
      )}
    </section>
  );
}
