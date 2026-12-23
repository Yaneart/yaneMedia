import { createMediaPath } from '@/shared/routing/routes';
import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { apiRequest } from '@/shared/api';

export type Content = {
  binding?: string;
  mediaRef: string;
  title: string;
  episode: { seasonNumber?: number; episodeNumber: number; absoluteEpisodeNumber?: number } | null;
};
type Member = { userId: string; displayName: string; handle: string; avatarUrl: string | null };
export type Timeline = { provider: string; edition: string; durationSeconds: number };
export const viewerLabels = {
  selecting: 'Выбирает источник',
  loading: 'Загружает видео',
  ad: 'Смотрит рекламу',
  ready: 'Готов',
  watching: 'Смотрит',
  error: 'Ошибка воспроизведения',
  offline: 'Нет связи',
};
export type ViewerStatus = Exclude<keyof typeof viewerLabels, 'offline'>;
export type Room = Content & {
  id: string;
  code: string;
  owner: boolean;
  generation: number;
  wait: boolean;
  waitingFor: string[];
  statuses: Record<string, keyof typeof viewerLabels>;
  serverTime: number;
  playback: {
    version: number;
    updatedAt: number;
    playing: boolean;
    positionSeconds: number;
    timeline?: Timeline;
  };
  members: Member[];
  control: 'owner' | 'all';
  sent?: string[];
  outcomes?: Record<string, 'declined' | 'expired' | 'unavailable'>;
  linkExpiresAt?: number;
};
export type WatchRequest = {
  id: string;
  title: string;
  sender: Member;
  existing: boolean;
  expiresAt: number;
};
export type Invitation = Content & {
  id: string;
  sender: Member;
  invitationId: string;
  expiresAt: number;
};

export type RoomTarget = Pick<Room, 'code' | 'mediaRef' | 'episode'>;
export function roomPath({ code, mediaRef, episode }: RoomTarget) {
  const params = new URLSearchParams();
  if (episode) {
    params.set('episode', String(episode.episodeNumber));
    if (episode.seasonNumber !== undefined) params.set('season', String(episode.seasonNumber));
  }
  return createMediaPath(mediaRef, code) + (params.size ? '?' + params : '');
}

export function roomLabel(item: Content) {
  return [item.title, roomDetails(item)].filter(Boolean).join(' · ');
}

export function roomDetails({ episode, binding }: Content) {
  const [kind, hash, index, bytes] = binding?.split(':') ?? [];
  let source = '';
  if (kind === 'torrent')
    source = `Раздача ${hash.slice(0, 10)}… · Файл №${index} (${(Number(bytes) / 1048576).toFixed(1)} МиБ)`;
  if (kind === 'ani') source = 'AniLiberty №' + hash;
  if (!episode) return source;
  return [
    source,
    episode.seasonNumber !== undefined && 'Сезон ' + episode.seasonNumber,
    'Серия ' + episode.episodeNumber,
  ]
    .filter(Boolean)
    .join(' · ');
}

function useRoomsKey() {
  const { state } = useAuth();
  return [
    'account',
    state.status === 'authenticated' ? getAuthAccountKey(state.user) : '',
    'rooms',
  ] as const;
}

export function useRooms() {
  const key = useRoomsKey();
  return useQuery({
    queryKey: key,
    enabled: !SERVER_TORRENT_ENABLED && !!key[1],
    staleTime: 15000,
    refetchOnWindowFocus: 'always',
    queryFn: async ({ signal }) => {
      const start = Date.now();
      const data = await apiRequest<{
        rooms: Room[];
        invitations: Invitation[];
        requests?: WatchRequest[];
        requested?: string[];
      }>('/rooms', {
        credentials: 'include',
        signal,
      });
      return { ...data, sampledAt: (start + Date.now()) / 2 };
    },
  });
}

export function postRoom<T = void>(path: string, body: object = {}, signal?: AbortSignal) {
  return apiRequest<T>('/rooms' + path, {
    method: 'POST',
    signal,
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function useRoomRenewal(room?: Pick<Room, 'id' | 'owner'>) {
  const id = room?.owner ? room.id : undefined;
  const [, accountKey] = useRoomsKey();
  const client = useQueryClient();
  useEffect(() => {
    if (!id || !accountKey) return;
    let stopped = false;
    let pending: AbortController | undefined;
    let timeout: number | undefined;

    async function renew() {
      if (stopped || pending) return;
      const controller = new AbortController();
      pending = controller;
      timeout = window.setTimeout(() => controller.abort(), 10_000);
      try {
        await postRoom('/' + id + '/reconnect', {}, controller.signal);
      } catch {
        if (!stopped) void client.invalidateQueries({ queryKey: ['account', accountKey, 'rooms'] });
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    }

    void renew();
    const timer = window.setInterval(renew, 20_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      pending?.abort();
    };
  }, [id, accountKey, client]);
}

export function useRoomAction() {
  const key = useRoomsKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: () => Promise<void>) => action(),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}
