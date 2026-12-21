import { useQueryClient } from '@tanstack/react-query';
import {
  cachedMediaSummaries,
  useMediaSummaryResolution,
  type MediaLocator,
} from '@/entities/media';

const firstBatchSize = 6;

function useLibraryBatch(refs: readonly MediaLocator[]) {
  const client = useQueryClient();
  const batch = useMediaSummaryResolution(refs, { refreshInBackground: true });
  const cards = batch.isLoading
    ? cachedMediaSummaries(client, refs)
    : new Map(
        batch.resolution?.matches.map(({ requestedMediaRef, media }) => [requestedMediaRef, media]),
      );
  return { ...batch, cards };
}

export function useLibraryMedia(mediaRefs: readonly MediaLocator[]) {
  const first = useLibraryBatch(mediaRefs.slice(0, firstBatchSize));
  const remaining = useLibraryBatch(mediaRefs.slice(firstBatchSize));
  const batches = [first, remaining];

  return {
    mediaByRequestedRef: new Map([...first.cards, ...remaining.cards]),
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
