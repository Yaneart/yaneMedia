import { useQuery } from '@tanstack/react-query';

import {
  resolveMediaSummaries,
  type MediaSummaryResolutionResult,
} from '../api/resolveMediaSummaries';
import type { MediaLocator } from './media';

export type MediaSummaryResolutionStatus = 'loading' | 'success' | 'empty' | 'error';

const emptyResolution: MediaSummaryResolutionResult = {
  items: [],
  matches: [],
  canonicalMediaRefs: new Map(),
  partial: false,
  degraded: false,
  stale: false,
};

const summaryStaleTimeMs = 15 * 60_000;

export function mediaSummaryResolutionQueryKey(mediaRefs: readonly MediaLocator[]) {
  return ['media', 'summaries', Array.from(mediaRefs)] as const;
}

export function useMediaSummaryResolution(mediaRefs: readonly MediaLocator[], enabled = true) {
  const requestedMediaRefs = Array.from(mediaRefs);
  const query = useQuery({
    queryKey: mediaSummaryResolutionQueryKey(requestedMediaRefs),
    queryFn: ({ signal }) => resolveMediaSummaries(requestedMediaRefs, signal),
    enabled: enabled && requestedMediaRefs.length > 0,
    placeholderData: (previousResolution) => previousResolution,
    staleTime: summaryStaleTimeMs,
  });
  const resolution = requestedMediaRefs.length === 0 ? emptyResolution : (query.data ?? null);

  let status: MediaSummaryResolutionStatus = 'loading';

  if (requestedMediaRefs.length === 0) {
    status = 'empty';
  } else if (resolution) {
    status = resolution.items.length > 0 ? 'success' : 'empty';
  } else if (query.isError || query.isPaused) {
    status = 'error';
  }

  return {
    resolution,
    status,
    isLoading: status === 'loading' || (requestedMediaRefs.length > 0 && query.isPlaceholderData),
    hasRefreshError: query.isError && resolution !== null,
    retry: () => {
      void query.refetch({ cancelRefetch: false });
    },
  };
}
