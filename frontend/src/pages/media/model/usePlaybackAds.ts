import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState } from 'react';
import {
  createMidrollClock,
  playbackAdsQueryOptions,
  uploadedAdVideoName,
  type PlaybackAds,
} from '@/entities/playback-ads';
import type { PlaybackEpisodeSelection } from '@/entities/playback';
import { createApiUrl } from '@/shared/api';

type ViewPlayback = {
  episode: PlaybackEpisodeSelection | null;
  file?: { sessionId: string; ref: string };
};

type Launch = ViewPlayback & { accountKey: string; sequence: number };

function sameEpisode(first: ViewPlayback['episode'], second: ViewPlayback['episode']) {
  return (
    (first?.seasonNumber ?? 1) === (second?.seasonNumber ?? 1) &&
    first?.episodeNumber === second?.episodeNumber
  );
}

function changedEpisode(previous: ViewPlayback, next: ViewPlayback) {
  if (previous.episode && next.episode) {
    return !sameEpisode(previous.episode, next.episode);
  }
  return (
    previous.file !== undefined &&
    next.file !== undefined &&
    previous.file.sessionId === next.file.sessionId &&
    previous.file.ref !== next.file.ref
  );
}

export function usePlaybackAds(accountKey: string, playback: ViewPlayback | null) {
  const viewId = useId();
  const client = useQueryClient();
  const [launch, setLaunch] = useState<Launch | null>(null);
  const admitted = useRef<string | null>(null);
  const currentLaunch = launch?.accountKey === accountKey ? launch : null;
  if (
    playback &&
    (!currentLaunch ||
      !sameEpisode(currentLaunch.episode, playback.episode) ||
      currentLaunch.file?.sessionId !== playback.file?.sessionId ||
      currentLaunch.file?.ref !== playback.file?.ref)
  ) {
    const sequence =
      currentLaunch && !changedEpisode(currentLaunch, playback)
        ? currentLaunch.sequence
        : (launch?.sequence ?? 0) + 1;
    setLaunch({ ...playback, accountKey, sequence });
  }
  const key = currentLaunch ? `${viewId}:${currentLaunch.sequence}` : null;
  const config = useQuery(playbackAdsQueryOptions(accountKey, key));
  const clock = useMemo(() => (key === null ? undefined : createMidrollClock()), [key]);
  const settings = config.data;
  const adBreak =
    settings && settings.videoUrls.length > 0
      ? {
          videoUrls: settings.videoUrls.map((url) =>
            uploadedAdVideoName(url) === null
              ? url
              : new URL(createApiUrl(url), window.location.href).href,
          ),
          ...(settings.clickUrls ? { clickUrls: settings.clickUrls } : {}),
          skipAfterSeconds: settings.skipAfterSeconds,
        }
      : null;
  return {
    playbackAds:
      playback && currentLaunch && key !== null
        ? ({
            launch: key,
            clipIds: settings?.clipIds,
            takePreroll() {
              if (admitted.current === key) return null;
              if (config.isPending) return undefined;
              admitted.current = key;
              return settings?.prerollEnabled ? adBreak : null;
            },
            midroll:
              clock && adBreak && settings?.midrollEnabled && settings.midrollIntervalMinutes > 0
                ? { clock, adBreak, intervalSeconds: settings.midrollIntervalMinutes * 60 }
                : undefined,
          } satisfies PlaybackAds)
        : undefined,
    prepareNext(next: ViewPlayback) {
      if (currentLaunch && !changedEpisode(currentLaunch, next)) return;
      const nextKey = `${viewId}:${(launch?.sequence ?? 0) + 1}`;
      return client.prefetchQuery(playbackAdsQueryOptions(accountKey, nextKey));
    },
  };
}
