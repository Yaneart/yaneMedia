import type { QueryClient } from '@tanstack/react-query';

import type { MediaSummaryResolutionResult } from '../api/resolveMediaSummaries';
import type { MediaSummary } from './media';

export function mediaSummaryQueryKey(mediaRef: string) {
  return ['media', 'summary', mediaRef] as const;
}

export function seedMediaSummary(queryClient: QueryClient, summary: MediaSummary) {
  queryClient.setQueryData(mediaSummaryQueryKey(summary.mediaRef), summary);
  queryClient.setQueryData(mediaSummaryQueryKey(summary.slug), summary);
}

// A new opening changes both batch keys. Keep already displayed cards until the new batches arrive.
export function cachedMediaSummaries(client: QueryClient, refs: readonly string[]) {
  const cards = new Map<string, MediaSummary>();
  const requested = new Set(refs);
  const batches = client.getQueriesData<MediaSummaryResolutionResult>({
    queryKey: ['media', 'summaries'],
  });
  for (const [, batch] of batches) {
    for (const { requestedMediaRef, media } of batch?.matches ?? []) {
      if (requested.has(requestedMediaRef)) cards.set(requestedMediaRef, media);
    }
  }
  for (const ref of requested) {
    const card = client.getQueryData<MediaSummary>(mediaSummaryQueryKey(ref));
    if (card) cards.set(ref, card);
  }
  return cards;
}
