import { useQuery } from '@tanstack/react-query';
import { hourlyFeaturedQueryOptions } from '@/shared/api';

import { getHomeFeed } from '../api/getHomeFeed';

export function useHomeFeed() {
  const homeQuery = useQuery({
    queryKey: ['media', 'home'],
    queryFn: ({ signal }) => getHomeFeed(signal),
    ...hourlyFeaturedQueryOptions,
  });
  return {
    featured: homeQuery.data?.featured,
    isFeaturedError: homeQuery.isError,
    isFeaturedPaused: homeQuery.isPaused,
    retryFeatured: () => {
      void homeQuery.refetch({ cancelRefetch: false });
    },
    collections: homeQuery.data?.collections ?? [],
    areCollectionsLoading: homeQuery.isPending && !homeQuery.isPaused,
    areCollectionsPaused: homeQuery.isPaused && homeQuery.data === undefined,
    isCollectionsError: homeQuery.isError && homeQuery.data === undefined,
    retryCollections: () => {
      void homeQuery.refetch({ cancelRefetch: false });
    },
  };
}
