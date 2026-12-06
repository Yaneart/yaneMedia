import type { UseQueryResult } from '@tanstack/react-query';
import { ErrorState, Feedback, LoadingState } from '@/shared';

export function ProfileSearchFeedback({
  valid,
  isSearchDraftPending,
  query,
}: {
  valid: boolean;
  isSearchDraftPending: boolean;
  query: Pick<UseQueryResult<readonly unknown[]>, 'data' | 'isPending' | 'isError' | 'refetch'>;
}) {
  if (isSearchDraftPending || (valid && query.isPending)) {
    return <LoadingState label="Ищем профили…" />;
  }
  if (!valid) return null;
  if (query.isError) {
    return (
      <ErrorState
        variant="section"
        title="Не удалось найти профили"
        onRetry={() => void query.refetch()}
      />
    );
  }
  return query.data?.length === 0 ? <Feedback>Профили не найдены.</Feedback> : null;
}
