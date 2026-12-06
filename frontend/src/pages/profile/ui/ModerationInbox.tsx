import { useQuery } from '@tanstack/react-query';
import { accountQueryKey } from '@/entities/auth';
import { getModerationInbox } from '@/entities/moderation/api/moderationWorkspaceApi';
import {
  formatModerationDate,
  formatModerationDetail,
  moderationActionLabels,
  reportReasonLabels,
  reportStatusLabels,
} from '@/entities/moderation/model/moderationPresentation';
import { Button, Feedback } from '@/shared';

export function ModerationInbox({ accountKey }: { accountKey: string }) {
  const query = useQuery({
    queryKey: [...accountQueryKey, accountKey, 'moderation-inbox'],
    queryFn: ({ signal }) => getModerationInbox(signal),
  });
  if (query.isError)
    return (
      <Feedback
        tone="error"
        actions={
          <Button size="small" variant="ghost" onClick={() => void query.refetch()}>
            Повторить
          </Button>
        }
      >
        Не удалось загрузить уведомления модерации.
      </Feedback>
    );
  if (!query.data || (!query.data.events.length && !query.data.reports.length)) return null;

  return (
    <details className="rounded-card border border-context-border bg-surface/70 p-4">
      <summary className="cursor-pointer font-semibold text-text-primary">
        Уведомления модерации
      </summary>
      {query.data.events.length > 0 && (
        <ul className="mt-3 divide-y divide-border">
          {query.data.events.map((event) => (
            <li key={event.id} className="py-2">
              <p className="font-semibold text-text-primary">
                {moderationActionLabels[event.action]}
              </p>
              <p className="text-sm text-text-secondary">
                {formatModerationDate(event.createdAt)}{' '}
                {formatModerationDetail(event.action, event.detail)}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-text-primary">
                {event.decision}
              </p>
            </li>
          ))}
        </ul>
      )}
      {query.data.reports.length > 0 && (
        <div className="mt-3">
          <h2 className="font-semibold text-text-primary">Мои жалобы</h2>
          <ul className="mt-1 divide-y divide-border">
            {query.data.reports.map((report) => (
              <li
                key={report.reportId}
                className="flex flex-wrap justify-between gap-2 py-2 text-sm"
              >
                <span>
                  {report.title && `${report.title} · `}
                  {reportReasonLabels[report.reason]} · {formatModerationDate(report.createdAt)}
                </span>
                <span className="font-semibold">{reportStatusLabels[report.status]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}
