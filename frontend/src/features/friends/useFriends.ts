import { useCallback, useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, me, useAuth } from '@/entities/auth';
import { mapAvatarUrl, type ProfileSearchResult } from '@/entities/profile/api/profileApi';
import { apiRequest, createApiUrl } from '@/shared/api';

export type Person = ProfileSearchResult & {
  userId: string;
  online?: boolean;
  watching?: string;
  watchId?: string;
  status: 'friends' | 'incoming' | 'outgoing' | 'blocked' | 'none' | 'unavailable';
};
export type FriendAction =
  'request' | 'cancel' | 'accept' | 'decline' | 'remove' | 'block' | 'unblock';

export function useFriendsKey() {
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
    queryFn: async ({ signal }) => {
      const path = filter
        ? '/friends/directory?' + new URLSearchParams({ handles: filter })
        : '/friends/directory';
      const rows = await apiRequest<Person[]>(path, { credentials: 'include', signal });
      return rows.map((row) => ({ ...row, avatarUrl: mapAvatarUrl(row.avatarUrl) }));
    },
  });
}

export type FriendNotice = {
  id: string;
  read: boolean;
  userId: string;
  displayName: string;
  handle: string;
  requestedAt: string;
  acceptedAt: string | null;
};

export function useFriendInbox() {
  const key = useFriendsKey();
  return useQuery({
    queryKey: [...key, 'notifications', 'inbox'],
    enabled: !!key[1],
    queryFn: ({ signal }) =>
      apiRequest<{ visible: boolean; shareWatching: boolean; items: FriendNotice[] }>(
        '/friends/inbox',
        {
          credentials: 'include',
          signal,
        },
      ),
    staleTime: 15000,
  });
}

export function useFriendSettings() {
  const key = useFriendsKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { visible: boolean; watching?: boolean } | { ids: string[] }) =>
      apiRequest<void>(
        'visible' in body
          ? body.watching
            ? '/friends/watching'
            : '/friends/visibility'
          : '/friends/read',
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
          body: JSON.stringify('visible' in body ? { visible: body.visible } : body),
        },
      ),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}

export function useFriendsLive(accountKey: string, title?: string, target?: string) {
  const liveSocket = useRef<WebSocket | undefined>(undefined);
  const getSocket = useCallback(() => {
    const socket = liveSocket.current;
    return socket && socket.readyState === WebSocket.OPEN ? socket : undefined;
  }, []);
  const watching = useRef('');
  useEffect(() => {
    const next = title
      ? title.slice(0, 300).replaceAll('\n', ' ') + (target ? '\n' + target : '')
      : '';
    if (next === watching.current) return;
    watching.current = next;
    getSocket()?.send('watching:' + next);
  }, [title, target, getSocket]);
  const client = useQueryClient();
  const { refresh } = useAuth();
  useEffect(() => {
    if (!accountKey || typeof WebSocket === 'undefined') return;
    const url = new URL(createApiUrl('/friends/live'), window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const queryKey = ['account', accountKey, 'friends'];
    let socket: WebSocket;
    let timer: number;
    let stopped = false;
    let delay = 1000;
    const syncRooms = () => {
      void client.invalidateQueries({ queryKey: ['account', accountKey, 'rooms'] });
    };
    const sync = () => {
      // React Query reuses an in-flight first read even after invalidation.
      void client.cancelQueries({
        queryKey,
        fetchStatus: 'fetching',
        predicate: (q) => q.state.status === 'pending',
      });
      void client.invalidateQueries({ queryKey });
    };
    function reportVisibility() {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(document.hidden ? 'hidden' : document.hasFocus() ? 'focused' : 'visible');
    }
    async function reconnect() {
      // Another tab may have logged out or switched accounts while offline.
      const session = await me().catch(() => undefined);
      if (stopped) return;
      if (session && (!session.user || getAuthAccountKey(session.user) !== accountKey)) {
        void refresh();
        return;
      }
      connect();
    }
    function connect() {
      socket = new WebSocket(url);
      liveSocket.current = socket;

      socket.onopen = () => {
        reportVisibility();
        if (watching.current) socket.send('watching:' + watching.current);
        delay = 1000;
        sync();
        syncRooms();
        void client.invalidateQueries({ queryKey: ['account', accountKey, 'chat'] });
      };
      socket.onmessage = ({ data }) => {
        if (stopped || typeof data !== 'string' || data.startsWith('{')) return;
        if (data === 'replies' || data === 'releases') {
          const key = data === 'replies' ? 'comment-replies' : 'release-notifications';
          void client.invalidateQueries({ queryKey: ['account', accountKey, key] });
          return;
        }
        if (data.startsWith('notice:')) {
          if (document.hidden) return;
          const notice = JSON.parse(data.slice(7)) as { id: string };
          window.dispatchEvent(new CustomEvent('yane-notice', { detail: { accountKey, notice } }));
          socket.send('received:' + notice.id);
          return;
        }
        if (typeof data === 'string' && data.startsWith('reaction:')) {
          const [, room, emoji] = data.split(':');
          window.dispatchEvent(new CustomEvent('room-reaction:' + room, { detail: emoji }));
        } else if (typeof data === 'string' && data.startsWith('chat:')) {
          void client.invalidateQueries({
            queryKey: ['account', accountKey, 'chat', data.slice(5)],
          });
        } else if (data === 'rooms') syncRooms();
        else sync();
      };
      socket.onclose = ({ code }) => {
        if (stopped) return;
        if (code === 4001) {
          void refresh();
          return;
        }
        timer = window.setTimeout(reconnect, delay);
        delay = Math.min(delay * 2, 15000);
      };
    }
    connect();
    document.addEventListener('visibilitychange', reportVisibility);
    window.addEventListener('focus', reportVisibility);
    window.addEventListener('blur', reportVisibility);
    return () => {
      document.removeEventListener('visibilitychange', reportVisibility);
      window.removeEventListener('focus', reportVisibility);
      window.removeEventListener('blur', reportVisibility);
      stopped = true;
      window.clearTimeout(timer);
      liveSocket.current = undefined;
      socket.close();
    };
  }, [accountKey, client, refresh]);
  return getSocket;
}

export function useFriendAction(userId: string, notificationId?: string) {
  const key = useFriendsKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: FriendAction) =>
      apiRequest<void>(
        `/friends/${userId}/${action}${notificationId ? '?notificationId=' + notificationId : ''}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-YaneMedia-CSRF': '1' },
        },
      ),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}
