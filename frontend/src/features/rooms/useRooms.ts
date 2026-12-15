import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { apiRequest } from '@/shared/api';

export type Content = {
  mediaRef: string;
  title: string;
  episode: { seasonNumber?: number; episodeNumber: number; absoluteEpisodeNumber?: number } | null;
};
type Member = { userId: string; displayName: string; handle: string; avatarUrl: string | null };
export type Timeline = { provider: string; edition: string; durationSeconds: number };
export type Room = Content & {
  id: string;
  owner: boolean;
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
export type Invitation = Content & {
  id: string;
  sender: Member;
  invitationId: string;
  expiresAt: number;
};

export type RoomTarget = Pick<Room, 'id' | 'mediaRef' | 'episode'>;
export function roomPath({ id, mediaRef, episode }: RoomTarget) {
  const params = new URLSearchParams({ room: id });
  if (episode) {
    params.set('episode', String(episode.episodeNumber));
    if (episode.seasonNumber !== undefined) params.set('season', String(episode.seasonNumber));
  }
  return '/media/' + encodeURIComponent(mediaRef) + '?' + params;
}

export function roomLabel({ title, episode }: Content) {
  if (!episode) return title;
  return [
    title,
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
    enabled: !!key[1],
    staleTime: 15000,
    refetchOnWindowFocus: 'always',
    queryFn: async ({ signal }) => {
      const start = Date.now();
      const data = await apiRequest<{ rooms: Room[]; invitations: Invitation[] }>('/rooms', {
        credentials: 'include',
        signal,
      });
      return { ...data, sampledAt: (start + Date.now()) / 2 };
    },
  });
}

export function postRoom<T = void>(path: string, body: object = {}) {
  return apiRequest<T>('/rooms' + path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function useRoomAction() {
  const key = useRoomsKey();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: () => Promise<void>) => action(),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}
