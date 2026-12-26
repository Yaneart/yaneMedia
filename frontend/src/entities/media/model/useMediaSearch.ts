import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { searchMedia } from '../api/searchMedia';
import type { MediaSummary, MediaType } from './media';
import {
  collectUniqueMediaSearchItems,
  createMediaSearchPage,
  getMediaSearchPageWindow,
} from './mediaSearchPagination';

export type MediaSearchStatus = 'idle' | 'loading' | 'success' | 'empty' | 'paused' | 'error';

export type MediaSearchFilters = {
  query: string;
  type?: MediaType;
  genre?: string | null;
  country?: string | null;
  year?: number | null;
  minimumRating?: number | null;
};

type NormalizedMediaSearchFilters = {
  query: string;
  type: MediaType | null;
  genre: string | null;
  country?: string;
  year: number | null;
  minimumRating: number | null;
};

function normalizeFilters(filters: MediaSearchFilters): NormalizedMediaSearchFilters {
  return {
    query: filters.query.trim(),
    type: filters.type ?? null,
    genre: filters.genre?.trim() || null,
    country: filters.country ?? undefined,
    year: filters.year ?? null,
    minimumRating: filters.minimumRating ?? null,
  };
}

function hasSearchCriteria(filters: NormalizedMediaSearchFilters) {
  return (
    filters.query.length > 0 ||
    filters.genre !== null ||
    filters.country !== undefined ||
    filters.year !== null ||
    filters.minimumRating !== null
  );
}

function filtersMatch(first: NormalizedMediaSearchFilters, second: NormalizedMediaSearchFilters) {
  return (
    first.query === second.query &&
    first.type === second.type &&
    first.genre === second.genre &&
    first.country === second.country &&
    first.year === second.year &&
    first.minimumRating === second.minimumRating
  );
}

async function loadSearchPage(
  filters: NormalizedMediaSearchFilters,
  offset: number,
  signal: AbortSignal,
) {
  const { requestLimit } = getMediaSearchPageWindow(offset);
  const items = await searchMedia(filters.query, {
    type: filters.type ?? undefined,
    genre: filters.genre ?? undefined,
    country: filters.country,
    year: filters.year ?? undefined,
    minimumRating: filters.minimumRating ?? undefined,
    offset,
    limit: requestLimit,
    signal,
  });

  return {
    filters,
    ...createMediaSearchPage(items, offset),
  };
}

export function useMediaSearch(filters: MediaSearchFilters, debounceMs = 300) {
  const { query: queryText, type, genre, country, year, minimumRating } = filters;
  const normalizedFilters = useMemo(
    () => normalizeFilters({ query: queryText, type, genre, country, year, minimumRating }),
    [country, genre, minimumRating, queryText, type, year],
  );
  const [debouncedFilters, setDebouncedFilters] = useState(normalizedFilters);
  const enabled = hasSearchCriteria(normalizedFilters);

  useEffect(() => {
    if (!enabled || debounceMs === 0) return;

    const timeoutId = window.setTimeout(() => setDebouncedFilters(normalizedFilters), debounceMs);

    return () => window.clearTimeout(timeoutId);
  }, [debounceMs, enabled, normalizedFilters]);

  const isDebounced = debounceMs === 0 || filtersMatch(normalizedFilters, debouncedFilters);

  const query = useInfiniteQuery({
    queryKey: ['media', 'search', normalizedFilters],
    queryFn: ({ pageParam, signal }) => loadSearchPage(normalizedFilters, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextOffset : undefined),
    enabled: enabled && isDebounced,
    staleTime: (query) => (query.state.data?.pages[0]?.items.length === 0 ? 15_000 : 300_000),
    placeholderData: (previous) =>
      previous?.pages[0]?.items.length &&
      previous.pages[0].filters.country === normalizedFilters.country
        ? previous
        : undefined,
  });

  const pages = query.data?.pages;
  const items: MediaSummary[] = useMemo(
    () => (pages ? collectUniqueMediaSearchItems(pages) : []),
    [pages],
  );
  const resultFilters = pages?.[0]?.filters ?? null;
  const isPreviousResult =
    resultFilters !== null && !filtersMatch(normalizedFilters, resultFilters);

  let status: MediaSearchStatus = 'loading';

  if (!enabled) {
    status = 'idle';
  } else if (items.length) {
    status = 'success';
  } else if (query.isPaused) {
    status = 'paused';
  } else if (query.isError) {
    status = 'error';
  } else if (pages && isDebounced && !query.isFetching) {
    status = 'empty';
  }

  return {
    items,
    resultFilters,
    status,
    isPreviousResult,
    isUpdating: enabled && (!isDebounced || (query.isFetching && !query.isFetchingNextPage)),
    hasRefreshError: query.isError && items.length > 0 && !query.isFetchNextPageError,
    pagination: query,
    retry: () => {
      void query.refetch({ cancelRefetch: false });
    },
  };
}
