import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/shared/api';
import type { PlayerAdBreak } from '@yaneart/yaneplayer';
import type { createMidrollClock } from './midrollClock';

export type PlaybackAdSettings = {
  enabled: boolean;
  videoUrls: string[];
  clickUrls?: (string | null)[];
  prerollEnabled: boolean;
  midrollEnabled: boolean;
  skipAfterSeconds: number;
  midrollIntervalMinutes: number;
};

export type ActivePlaybackAds = Omit<PlaybackAdSettings, 'enabled'> & { clipIds?: string[] };

export type PlaybackAdPlacement = 'preroll' | 'midroll';

type PlaybackAdStatistics = {
  clipId: string;
  videoUrl: string;
  placement: PlaybackAdPlacement;
  starts: number;
  skips: number;
  completions: number;
  errors: number;
};

export { createMidrollClock } from './midrollClock';
export { createAdStatistics, playerAdEvents } from './adStatistics';

export const PLAYBACK_AD_VIDEO_MAX_BYTES = 50 * 1024 * 1024;

export function uploadedAdVideoName(videoUrl: string): string | null {
  const name = /^\/playback\/ads\/videos\/[a-f0-9]{64}\/([^/?#]+\.mp4)$/.exec(videoUrl)?.[1];
  if (!name) return null;
  try {
    return decodeURIComponent(name);
  } catch {
    return null;
  }
}

export async function uploadPlaybackAdVideo(file: File): Promise<string> {
  const body = new FormData();
  body.append('name', file.name);
  body.append('video', file, 'upload.mp4');
  const { videoUrl } = await apiRequest<{ videoUrl: string }>('/admin/playback-ads/videos', {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1' },
    body,
  });
  return videoUrl;
}

export type PlaybackAds = {
  launch: string;
  clipIds?: readonly string[];
  takePreroll: () => PlayerAdBreak | null | undefined;
  midroll?: {
    adBreak: PlayerAdBreak;
    intervalSeconds: number;
    clock: ReturnType<typeof createMidrollClock>;
  };
};

export function playbackAdsQueryOptions(accountKey: string, playbackKey: string | null) {
  return queryOptions({
    queryKey: ['playback-ads', accountKey, playbackKey],
    queryFn: ({ signal }) =>
      apiRequest<ActivePlaybackAds | null>('/playback/ads', {
        credentials: 'include',
        signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
      }).catch(() => null),
    enabled: playbackKey !== null,
    staleTime: Infinity,
    gcTime: 30_000,
    networkMode: 'always',
    refetchOnWindowFocus: false,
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

export function adminPlaybackAdStatisticsQueryOptions(accountKey: string) {
  return queryOptions({
    queryKey: ['admin-playback-ad-statistics', accountKey],
    queryFn: ({ signal }) =>
      apiRequest<PlaybackAdStatistics[]>('/admin/playback-ads/statistics', {
        credentials: 'include',
        signal,
      }),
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

export function deletePlaybackAdStatistics({
  clipId,
  placement,
}: Pick<PlaybackAdStatistics, 'clipId' | 'placement'>) {
  return apiRequest<void>(
    `/admin/playback-ads/statistics/${encodeURIComponent(clipId)}/${placement}`,
    {
      method: 'DELETE',
      credentials: 'include',
      headers: { 'X-YaneMedia-CSRF': '1' },
    },
  );
}
