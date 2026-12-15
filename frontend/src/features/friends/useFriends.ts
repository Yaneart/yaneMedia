import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { mapAvatarUrl, type ProfileSearchResult } from '@/entities/profile/api/profileApi';
import { apiRequest } from '@/shared/api';

export type Person = ProfileSearchResult & {
  userId: string;
  status: 'friends' | 'incoming' | 'outgoing' | 'blocked' | 'none' | 'unavailable';
};
export type FriendAction =
  'request' | 'cancel' | 'accept' | 'decline' | 'remove' | 'block' | 'unblock';

function useFriendsKey() {
  const { state } = useAuth();
  return [
    'account',
    state.status === 'authenticated' ? getAuthAccountKey(state.user) : '',
    'friends',
  ] as const;
}

export function useFriends(handles?: string[]) {
  const key = useFriendsKey();
  const filter = handles?.join(',');
  return useQuery({
    queryKey: [...key, filter ?? null],
    enabled: !!key[1] && filter !== '',
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: 30000,
    queryFn: async ({ signal }) => {
      const path = filter
        ? '/friends/directory?' + new URLSearchParams({ handles: filter })
        : '/friends/directory';
      const rows = await apiRequest<Person[]>(path, { credentials: 'include', signal });
      return rows.map((row) => ({ ...row, avatarUrl: mapAvatarUrl(row.avatarUrl) }));
    },
  });
}

export function useFriendAction(userId: string) {
  const key = useFriendsKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: FriendAction) =>
      apiRequest<void>(`/friends/${userId}/${action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-YaneMedia-CSRF': '1' },
      }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}
