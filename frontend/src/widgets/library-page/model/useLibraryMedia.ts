import { useMediaSummaryResolution, type MediaLocator } from '@/entities/media';

const firstBatchSize = 6;

export function useLibraryMedia(mediaRefs: readonly MediaLocator[]) {
  const first = useMediaSummaryResolution(mediaRefs.slice(0, firstBatchSize), {
    refreshInBackground: true,
  });
  const remaining = useMediaSummaryResolution(mediaRefs.slice(firstBatchSize), {
    enabled: first.status !== 'loading',
    refreshInBackground: true,
  });
  const batches = [first, remaining];

  return {
    mediaByRequestedRef: new Map(
      [remaining, first].flatMap(({ resolution }) =>
        (resolution?.matches ?? []).map(
          ({ requestedMediaRef, media }) => [requestedMediaRef, media] as const,
        ),
      ),
    ),
    isLoading: batches.some((batch) => batch.isLoading),
    partial: batches.some((batch) => batch.resolution?.partial),
    hasError: batches.some((batch) => batch.status === 'error'),
    hasRefreshError: batches.some((batch) => batch.hasRefreshError),
    retry: () => {
      for (const batch of batches) {
        if (
          batch.status === 'error' ||
          batch.hasRefreshError ||
          batch.resolution?.partial ||
          batch.resolution?.stale
        ) {
          batch.retry();
        }
      }
    },
  };
}
