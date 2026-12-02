import { useQuery } from '@tanstack/react-query';

import { ApiClientError } from '@/shared/api';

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
const summaryRecoveryIntervalMs = 30_000;

export function mediaSummaryResolutionQueryKey(mediaRefs: readonly MediaLocator[]) {
  return ['media', 'summaries', Array.from(mediaRefs)] as const;
}

export function useMediaSummaryResolution(
  mediaRefs: readonly MediaLocator[],
  { enabled = true, refreshInBackground = false } = {},
) {
  const requestedMediaRefs = Array.from(mediaRefs);
  const query = useQuery<MediaSummaryResolutionResult>({
    queryKey: mediaSummaryResolutionQueryKey(requestedMediaRefs),
    queryFn: async ({ client, queryKey, signal }) => {
      const next = await resolveMediaSummaries(requestedMediaRefs, signal);
      if (!refreshInBackground || !next.partial) return next;

      const previous = client.getQueryData<MediaSummaryResolutionResult>(queryKey);
      if (!previous?.matches.length) return next;

      // A partial refresh can omit titles that were already shown.
      const byRef = new Map(previous.matches.map((match) => [match.requestedMediaRef, match]));
      for (const match of next.matches) byRef.set(match.requestedMediaRef, match);
      const matches = [...byRef.values()];
      return {
        ...next,
        items: [...new Map(matches.map(({ media }) => [media.mediaRef, media])).values()],
        matches,
        canonicalMediaRefs: new Map(
          matches.map(({ requestedMediaRef, media }) => [requestedMediaRef, media.mediaRef]),
        ),
      };
    },
    enabled: enabled && requestedMediaRefs.length > 0,
    placeholderData: (previousResolution) => previousResolution,
    staleTime: ({ state }) =>
      refreshInBackground && (state.data?.degraded || state.status === 'error')
        ? 0
        : summaryStaleTimeMs,
    ...(refreshInBackground && {
      refetchOnWindowFocus: true,
      refetchInterval: ({ state }) => {
        if (state.status === 'error' || state.data?.degraded) {
          const retryAfterMs =
            state.error instanceof ApiClientError ? state.error.retryAfterMs : null;
          return Math.max(summaryRecoveryIntervalMs, retryAfterMs ?? 0);
        }
        return state.data ? summaryStaleTimeMs : false;
      },
    }),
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
