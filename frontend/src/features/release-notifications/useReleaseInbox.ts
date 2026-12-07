import { useInfiniteQuery } from '@tanstack/react-query';
import { accountQueryKey } from '@/entities/auth';
import { getReleaseInbox } from './api';

export function useReleaseInbox(accountKey: string) {
  return useInfiniteQuery({
    queryKey: [...accountQueryKey, accountKey, 'release-notifications'],
    enabled: Boolean(accountKey),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => getReleaseInbox(pageParam, signal),
    getNextPageParam: (page) => page.next,
    staleTime: 20_000,
    refetchInterval: 45_000,
    retry: false,
  });
}
