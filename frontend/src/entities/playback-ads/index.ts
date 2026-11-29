import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/shared/api';

export type PlaybackAdSettings = {
  enabled: boolean;
  videoUrls: string[];
  prerollEnabled: boolean;
  midrollEnabled: boolean;
  skipAfterSeconds: number;
  midrollIntervalMinutes: number;
};

export type ActivePlaybackAds = Omit<PlaybackAdSettings, 'enabled'>;

export function playbackAdsQueryOptions(accountKey: string, playbackKey: string | null) {
  return queryOptions({
    queryKey: ['playback-ads', accountKey, playbackKey],
    queryFn: ({ signal }) =>
      apiRequest<ActivePlaybackAds | null>('/playback/ads', {
        credentials: 'include',
        signal,
      }),
    enabled: playbackKey !== null,
    staleTime: 0,
    gcTime: 0,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function adminPlaybackAdsQueryOptions(accountKey: string) {
  return queryOptions({
    queryKey: ['admin-playback-ads', accountKey],
    queryFn: ({ signal }) =>
      apiRequest<PlaybackAdSettings>('/admin/playback-ads', {
        credentials: 'include',
        signal,
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function savePlaybackAdSettings(settings: PlaybackAdSettings) {
  return apiRequest<PlaybackAdSettings>('/admin/playback-ads', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify(settings),
  });
}
