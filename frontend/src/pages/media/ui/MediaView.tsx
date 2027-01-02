import { useParams, useSearchParams } from 'react-router';
import { useRoomStart } from '@/features/rooms/useRoomStart';
import { useViewerStatus } from '@/features/rooms/useViewerStatus';
import { postRoom, useRoomRenewal, useRooms } from '@/features/rooms/useRooms';
import {
  aniBinding,
  torrentBinding,
  sourceIssue,
  sameEpisode,
  roomPosition,
  type RoomPlayback,
} from '@/features/rooms/playback';
import { RoomToolbar } from './RoomToolbar';
import { RoomChat } from '@/features/rooms/RoomChat';
import { useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import type { AnimeSeasonChainEntry, MediaDetails } from '@/entities/media';
import {
  getMediaSourcePlaybackIssue,
  mediaEpisodeAvailabilityQueryOptions,
  selectUsableAvailability,
  type MediaAvailability,
  type MediaSourceEpisodeRef,
  type MediaSourceOption,
} from '@/entities/media-source';
import {
  LOCAL_PLAYBACK_SOURCE_REF,
  isLocalPlaybackSourceRef,
  type PlaybackEpisodeSelection,
  type PlaybackSession,
} from '@/entities/playback';
import { isTorrentPlaybackSourceRef } from '@/entities/torrent-session';
import { FavoriteButton, useFavorites } from '@/features/favorite';
import { usePlaybackSession, usePlayerPreferences } from '@/features/playback-session';
import { MediaCommunity } from './MediaCommunity';
import { UserRating } from '@/features/user-rating';
import { SeasonSelector } from '@/features/season-selection';
import {
  LocalTorrentLaunch,
  useLocalTorrent,
  TorrentPreparation,
  TorrentResumePrompt,
  torrentEpisodes,
  initialTorrentEpisode,
  type TorrentEpisode,
} from '@/features/torrent-launch';
import {
  createPlaybackSourceCatalog,
  PlaybackSourcePicker,
  findDirectEpisodeByRef,
  findDirectEpisodeBySourceRef,
  getAdjacentDirectEpisodes,
  getAvailableDirectSourceForPlaybackPreference,
  getAvailableDirectSourceForTrack,
  getDirectEpisodeDisplayNumber,
  getDirectProviderSources,
  getDirectQualityKey,
  getDirectQualityOptions,
  getDirectTrackKey,
  getDirectTrackOptions,
  getPreferredSource,
  isDirectMediaSource,
  type DirectEpisodeOption,
  type PlaybackMode,
  type PlaybackSourcePanel,
} from '@/features/source-selection';
import { MediaDescriptionPanel, MediaInfo } from '@/widgets/media-info';
import {
  MediaPlayer,
  type MediaPlayerEmptyState,
  type MediaPlayerStatus,
} from '@/widgets/media-player';
import { YaneMark, YaneMarkField } from '@/shared';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

import type { MediaAvailabilityStatus } from '../model/useMediaAvailability';
import { useMediaEpisodeAvailability } from '../model/useMediaEpisodeAvailability';
import { useMediaEpisodePrefetch } from '../model/useMediaEpisodePrefetch';
import { createAnimeSeasonSelectorState } from '../model/animeSeasonNavigation';
import { createPlayerEpisodeNavigation } from '../model/playerEpisodeNavigation';
import { usePlaybackAds } from '../model/usePlaybackAds';
import { torrentEpisodeNavigation } from '../model/torrentEpisodeNavigation';
import {
  createAnimePlaybackEpisodes,
  getAvailabilityEpisode,
  restoreAnimeEpisodeCoordinates,
  usesEpisodePlayback,
} from '../model/animeEpisodeAvailability';
import { resolveAvailablePlaybackMode } from '../model/playbackModeResolution';
import { MediaRecommendations } from './MediaRecommendations';

export type MediaViewProps = {
  media: MediaDetails;
  kids?: boolean;
  animeSeasonChain: readonly AnimeSeasonChainEntry[];
  onAnimeSeasonChange: (seasonNumber: number) => void;
  initialEpisodeNumber?: number;
  initialSeasonNumber?: number;
  availability: MediaAvailability | null;
  availabilityPending: boolean;
  availabilityStatus: MediaAvailabilityStatus;
};

const emptyAvailability: MediaAvailability = {
  sources: [],
  episodes: [],
  checkedAt: '',
  degraded: false,
  hasExpiredSources: false,
};

function getMediaPlayerEmptyState(
  availability: MediaAvailability | null,
  availabilityPending: boolean,
  availabilityStatus: MediaAvailabilityStatus,
  hasPlaybackSources: boolean,
): MediaPlayerEmptyState | undefined {
  if (hasPlaybackSources) {
    return undefined;
  }

  if (availabilityPending || (!availability && availabilityStatus === 'loading')) {
    return undefined;
  }

  if (availability?.hasExpiredSources) {
    return {
      title: 'Ссылки на просмотр устарели',
      description: 'Мы обновляем доступные варианты просмотра.',
      visualCode: '↻',
      visualLabel: 'Обновление ссылок',
    };
  }

  if (availability?.degraded || availabilityStatus === 'error') {
    return {
      title: 'Ищем доступные варианты',
      description: 'Часть медиатеки временно не отвечает. Мы продолжим поиск автоматически.',
      visualCode: '…',
      visualLabel: 'Восстановление',
    };
  }

  return {
    title: 'Варианты просмотра пока не найдены',
    description: 'Для этого произведения сейчас нет доступных источников.',
    visualCode: '—',
    visualLabel: 'Нет источников',
  };
}

function getPlaybackEpisode(
  episode: DirectEpisodeOption | undefined,
): PlaybackEpisodeSelection | null {
  const episodeNumber = episode ? getDirectEpisodeDisplayNumber(episode) : undefined;

  if (!episode || episodeNumber === undefined) {
    return null;
  }

  return {
    seasonNumber: episode.seasonNumber,
    episodeNumber,
    absoluteEpisodeNumber: episode.absoluteEpisodeNumber,
  };
}

function matchesEpisode(episode: MediaSourceEpisodeRef, selection: MediaSourceEpisodeRef) {
  if (
    (['seasonNumber', 'episodeNumber', 'absoluteEpisodeNumber'] as const).some(
      (key) =>
        selection[key] !== undefined &&
        episode[key] !== undefined &&
        selection[key] !== episode[key],
    )
  )
    return false;

  const matchesAbsoluteEpisode =
    selection.absoluteEpisodeNumber !== undefined &&
    episode.absoluteEpisodeNumber === selection.absoluteEpisodeNumber;

  const matchesSeasonEpisode =
    selection.episodeNumber !== undefined &&
    episode.episodeNumber === selection.episodeNumber &&
    (selection.seasonNumber === undefined || episode.seasonNumber === selection.seasonNumber);

  return matchesAbsoluteEpisode || matchesSeasonEpisode;
}

function mergeEpisodeSources(
  baseSources: readonly MediaSourceOption[],
  availability: MediaAvailability | null,
  selection: MediaSourceEpisodeRef | null,
) {
  if (!availability || !selection) return baseSources;

  const exactSources = availability.episodes
    .filter((episode) => matchesEpisode(episode, selection))
    .flatMap((episode) => episode.sources)
    .filter(isDirectMediaSource);

  if (exactSources.length === 0) return baseSources;

  // Catalog track IDs can differ from the resolved episode IDs. Once a
  // provider responds, its resolved variants replace its catalog placeholders.
  const confirmedProviders = new Set(exactSources.map((source) => source.provider));
  return [
    ...new Map(
      [
        ...baseSources.filter((source) => !confirmedProviders.has(source.provider)),
        ...exactSources,
      ].map((source) => [source.sourceRef, source]),
    ).values(),
  ];
}

function episodeEmbedSources(
  generic: readonly MediaSourceOption[],
  availability: MediaAvailability | null,
  selection: MediaSourceEpisodeRef | null,
  preferScoped = false,
) {
  const playerKey = (source: MediaSourceOption) => source.label.trim().toLowerCase();
  const genericPlayers = new Set(generic.map(playerKey));
  const usablePlayers = new Set(
    generic.filter((source) => !getMediaSourcePlaybackIssue(source)).map(playerKey),
  );
  const exact =
    availability && selection
      ? availability.episodes
          .filter((episode) => matchesEpisode(episode, selection))
          .flatMap((episode) => episode.sources)
          .filter(
            (source) =>
              source.kind === 'embed' &&
              (!genericPlayers.has(playerKey(source)) ||
                ((preferScoped || !usablePlayers.has(playerKey(source))) &&
                  !getMediaSourcePlaybackIssue(source))),
          )
      : [];
  const replacements = new Set(exact.map(playerKey));
  return [...generic.filter((source) => !replacements.has(playerKey(source))), ...exact];
}

function findEpisodeMetadata(media: MediaDetails, episode: DirectEpisodeOption | undefined) {
  if (!episode || media.type === 'movie') return undefined;

  if (media.type === 'series') {
    return media.seasons
      .find((season) => season.number === episode.seasonNumber)
      ?.episodes.find((item) => item.episodeNumber === episode.episodeNumber);
  }

  return media.episodes.find((item) => {
    if (episode.releaseEpisodeNumber !== undefined) {
      return item.episodeNumber === episode.releaseEpisodeNumber;
    }

    if (
      episode.absoluteEpisodeNumber !== undefined &&
      item.absoluteEpisodeNumber === episode.absoluteEpisodeNumber
    ) {
      return true;
    }

    return item.episodeNumber === getDirectEpisodeDisplayNumber(episode);
  });
}

function hasSameEpisode(
  first: PlaybackEpisodeSelection | null,
  second: PlaybackEpisodeSelection | null,
) {
  if (!first || !second) return first === second;

  return (
    first.seasonNumber === second.seasonNumber &&
    first.episodeNumber === second.episodeNumber &&
    first.absoluteEpisodeNumber === second.absoluteEpisodeNumber
  );
}

export function MediaView({
  media,
  kids = false,
  animeSeasonChain,
  onAnimeSeasonChange,
  initialEpisodeNumber,
  initialSeasonNumber,
  availability,
  availabilityPending,
  availabilityStatus,
}: MediaViewProps) {
  const {
    session,
    continueWatchingEntries,
    status: progressStatus,
    startSession,
    pauseSession,
    resumeSession,
    updateProgress,
    endSession,
  } = usePlaybackSession();
  const { isFavorite, isFavoriteUpdating, addFavorite, removeFavorite, canUpdateFavorites } =
    useFavorites();
  const mediaIsFavorite = isFavorite(media.mediaRef);
  const mediaSession = session?.mediaRef === media.mediaRef ? session : null;
  const playbackIntentRef = useRef(mediaSession?.state);
  playbackIntentRef.current = mediaSession?.state;
  const storedProgress =
    mediaSession ?? continueWatchingEntries.find((entry) => entry.mediaRef === media.mediaRef);
  const currentAnimeSeason = animeSeasonChain.find((season) => season.mediaRef === media.mediaRef);
  const savedEpisode =
    media.type === 'anime'
      ? restoreAnimeEpisodeCoordinates(storedProgress?.episode ?? null, currentAnimeSeason)
      : storedProgress?.episode;
  const savedProgress =
    storedProgress && savedEpisode !== storedProgress.episode
      ? { ...storedProgress, episode: savedEpisode ?? null }
      : storedProgress;
  const preferences = usePlayerPreferences();
  const { state: authState } = useAuth();
  const accountKey =
    authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : authState.status;
  const queryClient = useQueryClient();
  const [torrentOpen, setTorrentOpen] = useState(false);
  const [sourcePickerRequest, setSourcePickerRequest] = useState<{ panel: PlaybackSourcePanel }>();
  const local = useLocalTorrent(preferences);
  const stopLocal = local.stop;
  const [localSelected, setLocalSelected] = useState(
    isLocalPlaybackSourceRef(savedProgress?.sourceRef ?? ''),
  );
  const [localPaused, setLocalPaused] = useState(false);
  const localAutoSession = useRef<string | null>(null);
  const localChoiceMade = useRef(false);
  const localConfirmedBinding = useRef<typeof local.playback>(null);
  const localBinding = useRef(local.playback);
  localBinding.current = local.playback;
  const localScope = `${accountKey}:${media.mediaRef}`;
  const currentLocalScope = useRef(localScope);
  currentLocalScope.current = localScope;
  const currentMediaSession = useRef(mediaSession);
  currentMediaSession.current = mediaSession;
  useEffect(
    () => () => {
      const current = currentMediaSession.current;
      if (current && isLocalPlaybackSourceRef(current.sourceRef)) pauseSession(current);
    },
    [localScope, pauseSession],
  );
  const torrentScopeRef = useRef(`${accountKey}:${media.mediaRef}`);
  useEffect(() => {
    const scope = `${accountKey}:${media.mediaRef}`;
    if (torrentScopeRef.current === scope) return;
    torrentScopeRef.current = scope;
    stopLocal();
    setLocalSelected(false);
    setLocalPaused(false);
    localChoiceMade.current = false;
    localConfirmedBinding.current = null;
    localAutoSession.current = null;
  }, [accountKey, media.mediaRef, stopLocal]);
  useEffect(() => {
    if (
      !localChoiceMade.current &&
      (isLocalPlaybackSourceRef(savedProgress?.sourceRef ?? '') ||
        isTorrentPlaybackSourceRef(savedProgress?.sourceRef ?? ''))
    ) {
      setLocalSelected(true);
    }
  }, [localScope, savedProgress?.sourceRef]);
  useEffect(() => {
    if (
      localSelected &&
      !local.playback &&
      !local.pending &&
      mediaSession &&
      isLocalPlaybackSourceRef(mediaSession.sourceRef)
    )
      pauseSession(mediaSession);
  }, [localSelected, local.playback, local.pending, mediaSession, pauseSession]);
  const catalog = createPlaybackSourceCatalog(
    availability ?? emptyAvailability,
    !usesEpisodePlayback(media),
  );
  const animeReleaseCoordinates =
    media.type === 'anime'
      ? (currentAnimeSeason ?? {
          number: 1,
          seasonEpisodeOffset: 0,
          absoluteEpisodeOffset: 0,
        })
      : undefined;
  const directEpisodes = createAnimePlaybackEpisodes(
    media,
    catalog.directEpisodes,
    animeReleaseCoordinates,
  );
  const animeSeasonSelector = createAnimeSeasonSelectorState(animeSeasonChain, media.mediaRef);
  const usesDirectEpisodes = usesEpisodePlayback(media) && directEpisodes.length > 0;
  const sessionDirectEpisode = usesDirectEpisodes
    ? (findDirectEpisodeBySourceRef(directEpisodes, savedProgress?.sourceRef) ??
      findDirectEpisodeByRef(directEpisodes, savedProgress?.episode))
    : undefined;
  const sessionDirectSource = usesDirectEpisodes
    ? sessionDirectEpisode?.sources.find((source) => source.sourceRef === savedProgress?.sourceRef)
    : catalog.directSources.find((source) => source.sourceRef === savedProgress?.sourceRef);

  const requestedEpisode =
    usesEpisodePlayback(media) && initialEpisodeNumber !== undefined
      ? { episodeNumber: initialEpisodeNumber, seasonNumber: initialSeasonNumber }
      : undefined;
  const requestedDirectEpisode =
    requestedEpisode &&
    directEpisodes.find(
      (episode) =>
        (getDirectEpisodeDisplayNumber(episode) === requestedEpisode.episodeNumber ||
          episode.episodeNumber === requestedEpisode.episodeNumber) &&
        (requestedEpisode.seasonNumber === undefined ||
          episode.seasonNumber === requestedEpisode.seasonNumber),
    );
  const initialDirectEpisode =
    requestedDirectEpisode ??
    sessionDirectEpisode ??
    directEpisodes.find((episode) => (episode.seasonNumber ?? 1) > 0) ??
    directEpisodes[0];
  const [selectedPlaybackMode, setSelectedPlaybackMode] = useState<PlaybackMode | null>(null);
  const [chosenEmbedSource, setChosenEmbedSource] = useState<MediaSourceOption>();
  const [selectedDirectEpisodeKey, setSelectedDirectEpisodeKey] = useState<string | null>(
    progressStatus === 'ready' ? (initialDirectEpisode?.key ?? null) : null,
  );
  const [chosenDirectSource, setChosenDirectSource] = useState<MediaSourceOption>();
  const [preferredDirectTrackKey, setPreferredDirectTrackKey] = useState<string | null>(
    sessionDirectSource && progressStatus === 'ready'
      ? getDirectTrackKey(sessionDirectSource)
      : null,
  );
  const episodeRequestRef = useRef<AbortController | null>(null);
  const userEpisodeSelectionRef = useRef(false);
  const [sourceSearchSettledMediaRef, setSourceSearchSettledMediaRef] = useState<string | null>(
    null,
  );
  const [playerStatus, setPlayerStatus] = useState<MediaPlayerStatus>('ready');
  const [directPlayback, setDirectPlayback] = useState<{
    session: PlaybackSession;
    source: MediaSourceOption;
    providerSources: readonly MediaSourceOption[];
  } | null>(null);
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);
  const retainedDirectPlayback =
    mediaSession &&
    !localSelected &&
    directPlayback?.session.sourceRef === mediaSession.sourceRef &&
    directPlayback.session.playbackKey === mediaSession.playbackKey &&
    hasSameEpisode(directPlayback.session.episode, mediaSession.episode)
      ? directPlayback
      : null;

  const selectedDirectEpisode = usesDirectEpisodes
    ? ((!userEpisodeSelectionRef.current ? requestedDirectEpisode : undefined) ??
      directEpisodes.find((episode) => episode.key === selectedDirectEpisodeKey) ??
      initialDirectEpisode)
    : undefined;
  const savedRequestedEpisode =
    requestedEpisode &&
    savedProgress?.episode &&
    matchesEpisode(savedProgress.episode, requestedEpisode)
      ? savedProgress.episode
      : undefined;
  const requestedTorrentEpisode =
    !userEpisodeSelectionRef.current && requestedEpisode
      ? (savedRequestedEpisode ?? getPlaybackEpisode(requestedDirectEpisode) ?? requestedEpisode)
      : undefined;
  const torrentResumePosition =
    requestedTorrentEpisode &&
    !hasSameEpisode(savedProgress?.episode ?? null, requestedTorrentEpisode)
      ? 0
      : (savedProgress?.positionSeconds ?? 0);
  const linkedEpisodeAvailability =
    !userEpisodeSelectionRef.current && requestedEpisode
      ? (getAvailabilityEpisode(media, requestedDirectEpisode) ??
        (media.type === 'series' && requestedEpisode.seasonNumber !== undefined
          ? requestedEpisode
          : null))
      : null;
  const availabilityEpisode =
    linkedEpisodeAvailability ?? getAvailabilityEpisode(media, selectedDirectEpisode);
  const {
    availability: episodeAvailability,
    isPending: episodeAvailabilityPending,
    retry: retryEpisodeAvailability,
  } = useMediaEpisodeAvailability(media.mediaRef, availabilityEpisode);
  const currentEmbedSources = episodeEmbedSources(
    catalog.embedSources,
    episodeAvailability,
    availabilityEpisode,
    Boolean(linkedEpisodeAvailability),
  );
  const hasEmbedMode = currentEmbedSources.length > 0;
  const sessionEmbedSource = currentEmbedSources.find(
    (source) =>
      source.sourceRef === savedProgress?.sourceRef && !getMediaSourcePlaybackIssue(source),
  );
  const playableChosenEmbedSource =
    chosenEmbedSource && !getMediaSourcePlaybackIssue(chosenEmbedSource)
      ? chosenEmbedSource
      : undefined;
  const selectedEmbedSource =
    (mediaSession?.sourceRef === playableChosenEmbedSource?.sourceRef
      ? playableChosenEmbedSource
      : undefined) ??
    currentEmbedSources.find((source) => source.sourceRef === chosenEmbedSource?.sourceRef) ??
    playableChosenEmbedSource ??
    sessionEmbedSource ??
    getPreferredSource(currentEmbedSources);
  const currentDirectSources = usesDirectEpisodes
    ? mergeEpisodeSources(
        selectedDirectEpisode?.sources ?? [],
        episodeAvailability,
        availabilityEpisode,
      )
    : catalog.directSources;
  const directModePending = usesDirectEpisodes && episodeAvailabilityPending;
  const usableDirectSources = currentDirectSources.filter(
    (source) => !getMediaSourcePlaybackIssue(source),
  );
  const firstDirectProvider = getDirectProviderSources(usableDirectSources)[0]?.provider;
  const playbackMode =
    selectedPlaybackMode ??
    (sessionEmbedSource
      ? 'embed'
      : resolveAvailablePlaybackMode(
          'direct',
          hasEmbedMode,
          usableDirectSources.length > 0 || retainedDirectPlayback !== null,
          directModePending && Boolean(sessionDirectEpisode),
        ));
  const directSession = playbackMode === 'direct' && !localSelected ? mediaSession : null;
  const hasPlaybackSources = Boolean(
    selectedEmbedSource ||
    currentDirectSources.length > 0 ||
    retainedDirectPlayback ||
    chosenDirectSource,
  );
  const usesPlayerEpisodes = playbackMode === 'direct' && usesDirectEpisodes;
  const sourcesPending = availabilityPending || directModePending;
  const isInitialSourceSearch = sourcesPending && sourceSearchSettledMediaRef !== media.mediaRef;
  const playerEmptyState = getMediaPlayerEmptyState(
    availability,
    availabilityPending || directModePending,
    availabilityStatus,
    hasPlaybackSources,
  );

  useEffect(() => {
    if (!sourcesPending && sourceSearchSettledMediaRef !== media.mediaRef) {
      setSourceSearchSettledMediaRef(media.mediaRef);
    }
  }, [media.mediaRef, sourceSearchSettledMediaRef, sourcesPending]);

  const adjacentAvailabilityEpisodes = getAdjacentDirectEpisodes(
    directEpisodes,
    selectedDirectEpisode,
  )
    .map((episode) => getAvailabilityEpisode(media, episode))
    .filter((episode): episode is MediaSourceEpisodeRef => episode !== null);
  const canPrefetchEpisodes =
    playbackMode === 'direct' &&
    episodeAvailability !== null &&
    currentDirectSources.some(
      (source) => source.availability === 'available' && source.browserSupported,
    );

  useMediaEpisodePrefetch(
    media.mediaRef,
    availabilityEpisode,
    adjacentAvailabilityEpisodes,
    canPrefetchEpisodes,
  );

  const preferredDirectProvider = chosenDirectSource?.provider ?? sessionDirectSource?.provider;
  const selectedDirectSource =
    retainedDirectPlayback?.source ??
    currentDirectSources.find((source) => source.sourceRef === chosenDirectSource?.sourceRef) ??
    (chosenDirectSource
      ? undefined
      : usableDirectSources.find((source) => source.sourceRef === savedProgress?.sourceRef)) ??
    getPreferredSource(
      usableDirectSources.filter((source) => source.provider === preferredDirectProvider),
    ) ??
    chosenDirectSource ??
    getPreferredSource(
      usableDirectSources.filter((source) => source.provider === firstDirectProvider),
    ) ??
    getPreferredSource(currentDirectSources);

  const selectedDirectTrackKey = selectedDirectSource
    ? getDirectTrackKey(selectedDirectSource)
    : null;
  const availablePreferredDirectSource = getAvailableDirectSourceForTrack(
    currentDirectSources,
    preferredDirectTrackKey,
  );

  useEffect(() => {
    if (!chosenEmbedSource && sessionEmbedSource && mediaSession) {
      setChosenEmbedSource(sessionEmbedSource);
      setSelectedPlaybackMode('embed');
    }

    if (selectedDirectEpisodeKey === null && selectedDirectEpisode && progressStatus === 'ready') {
      setSelectedDirectEpisodeKey(selectedDirectEpisode.key);
    }

    if (
      preferredDirectTrackKey === null &&
      selectedDirectTrackKey !== null &&
      mediaSession &&
      progressStatus === 'ready'
    ) {
      setPreferredDirectTrackKey(selectedDirectTrackKey);
    }
  }, [
    chosenEmbedSource,
    mediaSession,
    preferredDirectTrackKey,
    progressStatus,
    selectedDirectEpisode,
    selectedDirectEpisodeKey,
    selectedDirectTrackKey,
    sessionEmbedSource,
  ]);

  useEffect(() => {
    if (
      !mediaSession &&
      availablePreferredDirectSource &&
      selectedDirectTrackKey !== preferredDirectTrackKey
    ) {
      setChosenDirectSource(availablePreferredDirectSource);
    }
  }, [
    availablePreferredDirectSource,
    mediaSession,
    preferredDirectTrackKey,
    selectedDirectTrackKey,
  ]);

  const localFiles = torrentEpisodes(
    (local.snapshot?.files ?? [])
      .filter((file) => /\.(mkv|mp4|m4v|avi|mov|ts|webm)$/i.test(file.name) && file.size > 0)
      .map((file) => ({
        ref: file.fileRef,
        name: file.name,
        sizeBytes: file.size,
        fileIndex: file.fileIndex,
      })),
    media,
    currentAnimeSeason,
  );
  const selectedSource: MediaSourceOption | undefined = localSelected
    ? {
        sourceRef: `local:${local.playback?.source.id ?? 'selection'}`,
        provider: 'torrent',
        kind: 'hls',
        label: 'Торрент · на устройстве',
        url: local.playback?.source.url ?? '',
        availability: 'available',
        browserSupported: true,
      }
    : playbackMode === 'embed'
      ? selectedEmbedSource
      : selectedDirectSource;
  const selectedSourceRef = selectedSource?.sourceRef ?? null;

  const offeredProviderSources = currentDirectSources.filter(
    (source) => source.provider === selectedDirectSource?.provider,
  );
  const refreshedDirectSource = offeredProviderSources.find(
    (source) =>
      source.sourceRef === retainedDirectPlayback?.source.sourceRef &&
      !getMediaSourcePlaybackIssue(source),
  );
  const providerDirectSources =
    retainedDirectPlayback && !refreshedDirectSource
      ? retainedDirectPlayback.providerSources
      : offeredProviderSources;
  const directTracks = getDirectTrackOptions(providerDirectSources);
  const selectedDirectTrack = directTracks.find((track) => track.key === selectedDirectTrackKey);
  const directQualities = getDirectQualityOptions(selectedDirectTrack?.sources ?? []);
  const selectedDirectQualityKey = selectedDirectSource
    ? getDirectQualityKey(selectedDirectSource)
    : null;

  const selectedPlaybackEpisode = usesPlayerEpisodes
    ? getPlaybackEpisode(selectedDirectEpisode)
    : null;
  const sessionPlaybackEpisode = mediaSession?.episode ?? null;
  const sessionCatalogSource = selectedDirectEpisode?.sources.find(
    (source) => source.sourceRef === mediaSession?.sourceRef,
  );
  const sessionSourceMatches =
    mediaSession?.sourceRef === selectedSourceRef ||
    (usesPlayerEpisodes &&
      sessionCatalogSource !== undefined &&
      sessionCatalogSource.provider === selectedDirectSource?.provider);
  const isPlayerStarted = localSelected
    ? !!(local.snapshot || local.pending || local.error)
    : retainedDirectPlayback !== null ||
      (sessionSourceMatches &&
        (!usesPlayerEpisodes || hasSameEpisode(sessionPlaybackEpisode, selectedPlaybackEpisode)));
  const isSelectingSource =
    isInitialSourceSearch &&
    selectedPlaybackMode === null &&
    !isPlayerStarted &&
    !localSelected &&
    selectedSource?.sourceRef !== savedProgress?.sourceRef &&
    !(
      selectedSource &&
      isDirectMediaSource(selectedSource) &&
      !getMediaSourcePlaybackIssue(selectedSource)
    );
  // Catalog episode URLs may still be redirectors. The episode lookup confirms
  // the playback URL, including progressive results from that lookup.
  const directSourceUnconfirmed =
    usesPlayerEpisodes &&
    !retainedDirectPlayback &&
    !localSelected &&
    !mergeEpisodeSources([], episodeAvailability, availabilityEpisode).some(
      (source) => source.sourceRef === selectedDirectSource?.sourceRef,
    );
  const playbackFailed =
    playerStatus === 'error' ||
    (directSourceUnconfirmed && isPlayerStarted && !episodeAvailabilityPending);
  const playerSource = retainedDirectPlayback
    ? { ...retainedDirectPlayback.source, expiresAt: undefined }
    : selectedSource?.url && (!isPlayerStarted || !directSourceUnconfirmed)
      ? selectedSource
      : undefined;
  const localFile = localSelected ? local.playback?.fileRef : undefined;
  const localSessionId = localSelected ? local.snapshot?.sessionId : undefined;
  const { playbackAds, prepareNext } = usePlaybackAds(
    accountKey,
    isPlayerStarted &&
      !playbackFailed &&
      !(localSelected && local.error) &&
      (playerSource?.kind === 'mp4' || playerSource?.kind === 'hls') &&
      !getMediaSourcePlaybackIssue(playerSource)
      ? {
          episode: localSelected
            ? (localFiles.find((row) => row.file.ref === localFile)?.episode ?? null)
            : sessionPlaybackEpisode,
          file:
            usesEpisodePlayback(media) && localFile && localSessionId
              ? { sessionId: localSessionId, ref: localFile }
              : undefined,
        }
      : null,
  );
  const alternativePanel = usableDirectSources.some(
    (source) => source.provider !== selectedSource?.provider,
  )
    ? 'direct'
    : currentEmbedSources.some(
          (source) =>
            source.provider !== selectedSource?.provider && !getMediaSourcePlaybackIssue(source),
        )
      ? 'players'
      : undefined;

  useEffect(() => {
    if (
      !directSession ||
      retainedDirectPlayback ||
      !isPlayerStarted ||
      directSourceUnconfirmed ||
      !selectedDirectSource ||
      getMediaSourcePlaybackIssue(selectedDirectSource)
    )
      return;

    // Source discovery can refresh signed URLs while the original stream is still playing.
    setDirectPlayback({
      session: directSession,
      source: selectedDirectSource,
      providerSources: offeredProviderSources,
    });
  }, [
    directSession,
    directSourceUnconfirmed,
    isPlayerStarted,
    offeredProviderSources,
    retainedDirectPlayback,
    selectedDirectSource,
  ]);

  useEffect(
    () => () => episodeRequestRef.current?.abort(),
    [accountKey, media.mediaRef, selectedSourceRef],
  );

  const resetPlayer = useCallback(() => {
    localChoiceMade.current = true;
    stopLocal();
    setLocalSelected(false);
    episodeRequestRef.current?.abort();
    if (mediaSession) {
      endSession();
    }
    setPlayerStatus('ready');
  }, [endSession, mediaSession, stopLocal]);

  const selectEmbedSource = (sourceRef: string) => {
    const source = currentEmbedSources.find((candidate) => candidate.sourceRef === sourceRef);
    if (!source) return;
    setSelectedPlaybackMode('embed');
    setChosenEmbedSource(source);
    if (sourceRef === selectedSourceRef) return;

    resetPlayer();
    if (isPlayerStarted && playbackFailed && !getMediaSourcePlaybackIssue(source)) {
      startBrowserPlayback(source);
    }
  };

  const startDirectPlayback = useCallback(
    (
      source: MediaSourceOption,
      episode: DirectEpisodeOption | undefined,
      positionSeconds: number,
    ) => {
      const episodeMetadata = findEpisodeMetadata(media, episode);

      startSession({
        mediaRef: media.mediaRef,
        mediaSnapshot: {
          title: media.title,
          slug: media.slug,
          artwork: media.poster,
        },
        sourceRef: source.sourceRef,
        episode: usesDirectEpisodes ? getPlaybackEpisode(episode) : null,
        positionSeconds,
        durationSeconds:
          episodeMetadata?.runtimeMinutes !== undefined
            ? episodeMetadata.runtimeMinutes * 60
            : media.runtimeMinutes !== undefined
              ? media.runtimeMinutes * 60
              : null,
      });
      setPlayerStatus('loading');
    },
    [media, startSession, usesDirectEpisodes],
  );

  const selectDirectSource = (
    source: MediaSourceOption | undefined,
    continuePlayback = true,
    positionSeconds = mediaSession &&
    hasSameEpisode(mediaSession.episode, getPlaybackEpisode(selectedDirectEpisode))
      ? mediaSession.positionSeconds
      : 0,
    intent = mediaSession?.state,
  ) => {
    if (!source) return;

    setSelectedPlaybackMode('direct');
    setChosenDirectSource(source);
    if (source.sourceRef === selectedSourceRef) return;

    episodeRequestRef.current?.abort();
    if (continuePlayback && isPlayerStarted) {
      startDirectPlayback(source, selectedDirectEpisode, positionSeconds);
      if (intent === 'paused') pauseSession();
    } else {
      resetPlayer();
    }
  };

  const hash = local.snapshot?.infoHash;
  const playingFile = localFiles.find((row) => row.file.ref === localFile);
  const binding = localSelected
    ? torrentBinding(hash, playingFile?.file)
    : aniBinding(playerSource);
  const roomContent = {
    binding,
    mediaRef: media.mediaRef,
    title: media.title,
    episode: usesEpisodePlayback(media)
      ? ((localSelected ? playingFile?.episode : selectedPlaybackEpisode) ??
        requestedEpisode ??
        sessionPlaybackEpisode ??
        null)
      : null,
  };
  const [roomParams] = useSearchParams();
  const [chatPlayer, setChatPlayer] = useState<HTMLElement | null>(null);
  const [chatSlot, setChatSlot] = useState<HTMLDivElement | null>(null);
  const roomsQuery = useRooms();
  const rooms = kids ? [] : roomsQuery.data?.rooms.filter((r) => r.mediaRef === media.mediaRef);
  const requestedRoom = useParams().roomCode ?? roomParams.get('room');
  const room = requestedRoom
    ? rooms?.find((r) => r.code === requestedRoom || r.id === requestedRoom)
    : (rooms?.find((r) => r.owner) ?? rooms?.[0]);
  useRoomRenewal(room);
  const [adActive, setAdActive] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const roomFile = room?.binding?.startsWith('torrent:') ? room.binding : undefined;
  const roomStart =
    roomFile && room && roomsQuery.data
      ? roomPosition({ room, sampledAt: roomsQuery.data.sampledAt })
      : undefined;
  const targetFile = roomFile
    ? localFiles.find(
        (row) =>
          torrentBinding(hash, row.file) === roomFile &&
          sameEpisode(row.episode, room?.episode ?? null),
      )
    : undefined;
  const unavailable =
    localSelected && !binding
      ? sourceIssue(playerSource, localSelected)
      : localSelected &&
          usesEpisodePlayback(media) &&
          (!playingFile?.episode || playingFile.ambiguous || playingFile.supplemental)
        ? 'Выберите однозначно определённую серию.'
        : playerSource?.provider === 'aniliberty-streaming' && !binding
          ? 'Выберите доступную серию AniLiberty.'
          : '';
  const [fileError, setFileError] = useState<string>();
  const issue = !room
    ? ''
    : roomFile && roomFile !== binding
      ? !localSelected
        ? 'Выберите «Торрент» и подтвердите открытие раздачи комнаты.'
        : fileError ||
          local.error ||
          (targetFile || local.pending
            ? 'Подготовка файла комнаты…'
            : 'Файл комнаты не найден. Проверьте раздачу или обновите приложение и повторите выбор.')
      : !roomFile && localSelected
        ? 'В этой комнате выбран прямой источник.'
        : unavailable || sourceIssue(playerSource, localSelected, binding);
  const previousTorrentRoom = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      previousTorrentRoom.current &&
      previousTorrentRoom.current !== room?.id &&
      roomsQuery.data &&
      localSelected
    )
      resetPlayer();
    previousTorrentRoom.current = roomFile ? room?.id : undefined;
  }, [room, roomsQuery.data, roomFile, localSelected, resetPlayer]);
  const canControl = !room || room.owner || room.control === 'all';
  const episodeMatches =
    !room ||
    (sameEpisode(room.episode, roomContent.episode) &&
      (!room.binding?.startsWith('ani:') ||
        room.episode?.absoluteEpisodeNumber === selectedPlaybackEpisode?.absoluteEpisodeNumber));
  const matchingAnime =
    room?.binding?.startsWith('ani:') && episodeMatches && room.binding !== binding
      ? getPreferredSource(
          usableDirectSources.filter((source) => aniBinding(source) === room.binding),
        )
      : undefined;
  const viewer = useViewerStatus(
    room,
    playbackFailed || fileError
      ? 'error'
      : adActive
        ? 'ad'
        : !episodeMatches || local.pending
          ? 'loading'
          : !isPlayerStarted || issue || room?.binding !== binding
            ? 'selecting'
            : 'loading',
    playerSource?.sourceRef,
  );
  const roomPlayback: RoomPlayback | undefined =
    room && !issue && room.binding === binding && episodeMatches && roomsQuery.data
      ? {
          room,
          binding,
          sampledAt: roomsQuery.data.sampledAt,
          status: viewer.status,
          requestStart: viewer.requestStart,
          report: setSyncMessage,
          send: async (command) =>
            (
              await postRoom<{ playback: { version: number } }>(
                '/' + room.id + '/playback',
                command,
              )
            ).playback.version,
          refresh: () => {
            void roomsQuery.refetch();
          },
        }
      : undefined;

  const selectDirectEpisode = async (
    episode: DirectEpisodeOption,
    hostSignal: AbortSignal,
    remote = false,
  ) => {
    hostSignal.throwIfAborted();
    if (!remote && room && !canControl) throw new Error('Серии переключает владелец комнаты');
    if (episode.key === selectedDirectEpisode?.key) return;
    episodeRequestRef.current?.abort();
    const request = new AbortController();
    episodeRequestRef.current = request;
    const signal = AbortSignal.any([hostSignal, request.signal]);
    const coordinates = getAvailabilityEpisode(media, episode);
    if (!coordinates) {
      episodeRequestRef.current = null;
      throw new Error('Серия недоступна');
    }
    const adSettings = isPlayerStarted
      ? prepareNext({ episode: getPlaybackEpisode(episode) })
      : undefined;
    const options = mediaEpisodeAvailabilityQueryOptions(queryClient, media.mediaRef, coordinates);
    const cancel = () => {
      const query = queryClient.getQueryCache().find({ queryKey: options.queryKey, exact: true });
      if (query?.getObserversCount() === 0)
        void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
    };
    signal.addEventListener('abort', cancel, { once: true });
    const candidates = (resolved: MediaAvailability | null) =>
      mergeEpisodeSources([], resolved, coordinates).filter(
        (source) =>
          (remote && room?.binding?.startsWith('ani:')
            ? aniBinding(source) === room.binding
            : source.provider === selectedDirectSource?.provider) &&
          !getMediaSourcePlaybackIssue(source),
      );
    const preferred = (sources: readonly MediaSourceOption[]) => {
      if (room?.binding?.startsWith('ani:') && new Set(sources.map(aniBinding)).size > 1)
        throw new Error('Несколько версий серии. Выберите релиз вручную.');
      return getAvailableDirectSourceForPlaybackPreference(
        sources,
        selectedDirectTrackKey ?? preferredDirectTrackKey,
        selectedDirectQualityKey,
      );
    };
    try {
      const cached = queryClient.getQueryData(options.queryKey);
      let sources = candidates(cached ? selectUsableAvailability(cached.availability) : null);
      let source = preferred(sources);
      if (!source) {
        const result = await queryClient.fetchQuery({ ...options, staleTime: 0, retry: false });
        signal.throwIfAborted();
        sources = candidates(selectUsableAvailability(result.availability));
        source = preferred(sources) ?? getPreferredSource(sources);
      }
      signal.throwIfAborted();
      if (!source) throw new Error('Для этой серии пока нет доступного источника');
      const nextBinding = aniBinding(source);
      if (
        room &&
        (remote
          ? nextBinding !== room.binding
          : room.binding?.split(':')[1] !== nextBinding?.split(':')[1])
      )
        throw new Error('Выберите соответствующий релиз и серию комнаты.');
      await adSettings;
      signal.throwIfAborted();
      // Refresh before switching locally so the old room episode cannot switch us back.
      if (!remote && room) {
        await postRoom('/' + room.id + '/playback', {
          version: room.playback.version,
          action: 'episode',
          binding: nextBinding,
          episode: getPlaybackEpisode(episode),
        }).finally(() => roomsQuery.refetch());
        signal.throwIfAborted();
      }
      userEpisodeSelectionRef.current = true;
      setSelectedPlaybackMode(playbackMode);
      setSelectedDirectEpisodeKey(episode.key);
      setChosenDirectSource(source);
      episodeRequestRef.current = null;
      if (isPlayerStarted) {
        startDirectPlayback(source, episode, 0);
        if (playbackIntentRef.current === 'paused') pauseSession();
      } else resetPlayer();
    } finally {
      signal.removeEventListener('abort', cancel);
      if (episodeRequestRef.current === request) episodeRequestRef.current = null;
    }
  };

  const followEpisode = useEffectEvent(async (signal: AbortSignal) => {
    if (adActive || !room?.episode || episodeMatches || issue || episodeRequestRef.current) return;
    if (roomFile) return;
    const matches = directEpisodes.filter(
      (e) =>
        sameEpisode(getPlaybackEpisode(e), room.episode) &&
        (!room.binding || e.absoluteEpisodeNumber === room.episode?.absoluteEpisodeNumber),
    );
    if (matches.length !== 1) throw new Error();
    await selectDirectEpisode(matches[0], signal, true);
  });
  const roomEpisode = JSON.stringify([room?.episode, room?.binding]);
  useEffect(() => {
    const request = new AbortController();
    void followEpisode(request.signal).catch(() => {
      if (!request.signal.aborted)
        setSyncMessage(
          'Не удалось однозначно определить серию комнаты. Выберите релиз и серию вручную.',
        );
    });
    return () => request.abort();
  }, [
    room?.id,
    adActive,
    roomEpisode,
    episodeMatches,
    issue,
    directEpisodes.length,
    selectedSource?.provider,
  ]);

  const selectDirectProvider = (provider: string) => {
    const sources = currentDirectSources.filter((source) => source.provider === provider);
    const source =
      getAvailableDirectSourceForPlaybackPreference(
        sources,
        preferredDirectTrackKey,
        selectedDirectQualityKey,
      ) ?? getPreferredSource(sources);
    if (!source) return;
    setPreferredDirectTrackKey(getDirectTrackKey(source));
    selectDirectSource(source, !localSelected);
  };

  const selectLocalFile = async (fileRef: string, signal?: AbortSignal) => {
    setPlayerStatus('loading');
    const row = localFiles.find((row) => row.file.ref === fileRef);
    const resume =
      row &&
      !row.ambiguous &&
      !row.supplemental &&
      savedProgress &&
      (usesEpisodePlayback(media)
        ? row.episode !== null && hasSameEpisode(row.episode, savedProgress.episode)
        : localFiles.filter((file) => !file.supplemental).length === 1);
    try {
      if (roomFile && fileRef !== targetFile?.file.ref) return;
      await local.prepare(fileRef, roomStart ?? (resume ? torrentResumePosition : 0), signal);
      if (!signal?.aborted) setTorrentOpen(false);
    } catch {
      // The hook publishes a friendly error only for the current selection.
    }
  };
  const initialLocalFile = roomFile
    ? targetFile
    : initialTorrentEpisode(
        localFiles,
        requestedTorrentEpisode ?? savedProgress?.episode ?? selectedPlaybackEpisode,
      );
  const localLaunchError =
    local.error ??
    (!roomFile && local.snapshot?.state === 'awaiting_file' && !local.pending && !initialLocalFile
      ? 'В раздаче нет подходящего видео. Выберите другую раздачу.'
      : null);
  useEffect(() => {
    if (
      !localSelected ||
      !local.snapshot ||
      local.snapshot.state !== 'awaiting_file' ||
      local.pending ||
      progressStatus === 'loading' ||
      localAutoSession.current === local.snapshot.sessionId
    )
      return;
    localAutoSession.current = local.snapshot.sessionId;
    if (initialLocalFile) void selectLocalFile(initialLocalFile.file.ref);
  });
  const switchFile = async (row: TorrentEpisode, signal: AbortSignal) => {
    const ads = prepareNext({
      episode: row.episode,
      file:
        usesEpisodePlayback(media) && localSessionId
          ? { sessionId: localSessionId, ref: row.file.ref }
          : undefined,
    });
    await local.prepare(row.file.ref, 0, signal, ads);
  };
  const selectFile = async (row: TorrentEpisode, signal: AbortSignal) => {
    if (!room) return switchFile(row, signal);
    const next = torrentBinding(hash, row.file);
    if (!canControl || !roomFile || !next || !row.episode || row.ambiguous || row.supplemental)
      throw new Error('Недоступная серия комнаты');
    signal.throwIfAborted();
    await postRoom('/' + room.id + '/playback', {
      action: 'episode',
      version: room.playback.version,
      episode: row.episode,
      binding: next,
    }).finally(() => roomsQuery.refetch());
  };
  const followFile = useEffectEvent(async (signal: AbortSignal) => {
    if (!playingFile || !targetFile || !roomFile || roomFile === binding || adActive) return;
    await switchFile(targetFile, signal);
  });
  const targetRef = targetFile?.file.ref;
  // If the room advanced during initial preparation, reconcile the just-loaded file too.
  const openedSession = local.playback?.signal;
  useEffect(() => {
    const request = new AbortController();
    setFileError(undefined);
    void followFile(request.signal).catch(() => {
      if (!request.signal.aborted)
        setFileError('Не удалось открыть серию. Повторите выбор раздачи.');
    });
    return () => request.abort();
  }, [roomFile, targetRef, adActive, openedSession]);
  const playerNavigation =
    localSelected && (usesEpisodePlayback(media) || localFiles.length > 1)
      ? {
          ...torrentEpisodeNavigation(
            localFiles,
            local.snapshot?.selectedFileRef ?? null,
            media.type !== 'series',
            selectFile,
          ),
          pending: local.pending,
        }
      : usesPlayerEpisodes
        ? createPlayerEpisodeNavigation(
            directEpisodes,
            selectedDirectEpisode,
            media.type === 'anime' ||
              directEpisodes.every((episode) => episode.seasonNumber === undefined),
            selectDirectEpisode,
          )
        : undefined;

  const startBrowserPlayback = (source: MediaSourceOption) => {
    localChoiceMade.current = true;
    const episode =
      isDirectMediaSource(source) && usesDirectEpisodes
        ? getPlaybackEpisode(selectedDirectEpisode)
        : null;
    const positionSeconds =
      roomPlayback && roomPlayback.room.playback.version > 0
        ? roomPosition(roomPlayback)
        : savedProgress &&
            !userEpisodeSelectionRef.current &&
            hasSameEpisode(savedProgress.episode, episode)
          ? savedProgress.positionSeconds
          : 0;

    if (isDirectMediaSource(source)) {
      setSelectedPlaybackMode('direct');
      setChosenDirectSource(source);
      setPreferredDirectTrackKey(getDirectTrackKey(source));
      startDirectPlayback(source, selectedDirectEpisode, positionSeconds);
      return;
    }

    setSelectedPlaybackMode('embed');
    setChosenEmbedSource(source);
    startSession({
      mediaRef: media.mediaRef,
      mediaSnapshot: {
        title: media.title,
        slug: media.slug,
        artwork: media.poster,
      },
      sourceRef: source.sourceRef,
      episode,
      positionSeconds,
      durationSeconds: null,
    });
    userEpisodeSelectionRef.current = false;
    setPlayerStatus('loading');
  };

  const roomStartIssue = useRoomStart(
    roomPlayback,
    isPlayerStarted || directSourceUnconfirmed ? undefined : playerSource,
    startBrowserPlayback,
  );

  const loadPlayer = () => {
    if (selectedSource && !getMediaSourcePlaybackIssue(selectedSource)) {
      startBrowserPlayback(selectedSource);
    }
  };

  const handlePlayerReady = useCallback(() => {
    setPlayerStatus('ready');
  }, []);

  const restartDirectPlayback = (source: MediaSourceOption) => {
    if (retainedDirectPlayback) setDirectPlayback({ ...retainedDirectPlayback, source });
    setPlayerStatus('loading');
  };

  const handlePlayerError = () => {
    if (refreshedDirectSource && refreshedDirectSource.url !== retainedDirectPlayback?.source.url) {
      restartDirectPlayback(refreshedDirectSource);
      return;
    }
    setPlayerStatus('error');
  };

  return (
    <div className="media-view-container">
      <div className={`media-view${media.description ? ' media-view-with-description' : ''}`}>
        <div className="media-view-info min-w-0">
          <MediaInfo
            media={media}
            variant="watch"
            ratings={<UserRating media={media} compact />}
            navigation={
              animeSeasonSelector && (
                <SeasonSelector
                  seasons={animeSeasonSelector.options}
                  selectedSeasonNumber={animeSeasonSelector.selectedSeasonNumber}
                  onSeasonChange={onAnimeSeasonChange}
                  variant="inline"
                />
              )
            }
            actions={
              <FavoriteButton
                kids={kids}
                isFavorite={mediaIsFavorite}
                disabled={!canUpdateFavorites || isFavoriteUpdating(media.mediaRef)}
                onFavoriteChange={(nextIsFavorite) => {
                  if (nextIsFavorite) {
                    addFavorite(media.mediaRef);
                  } else {
                    removeFavorite(media.mediaRef);
                  }
                }}
                mediaTitle={media.title}
              />
            }
          />
        </div>

        <div className="media-view-playback min-w-0">
          <div className="contents">
            <div className="media-player-frame min-w-0 overflow-visible rounded-card border border-context-border bg-surface shadow-surface">
              <div className="relative z-20 isolate">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-t-card bg-linear-to-br from-watermark/28 via-watermark/18 to-watermark/24"
                >
                  <YaneMarkField />
                  <YaneMark className="absolute -top-10 -right-12 size-56 rotate-[138deg] text-watermark opacity-[0.26]" />
                  <div className="absolute inset-0 bg-linear-to-br from-transparent via-transparent to-watermark/8" />
                </div>
                <div className="media-player-toolbar relative z-10 flex min-w-0 flex-wrap items-center gap-3 rounded-t-card bg-surface/70 px-4 py-3">
                  {!kids && (
                    <RoomToolbar
                      player={chatPlayer}
                      requestedRoom={requestedRoom}
                      authenticated={authState.status === 'authenticated'}
                      room={room}
                      content={roomContent}
                      unavailable={unavailable}
                    />
                  )}
                  {room && <div ref={setChatSlot} />}
                  {room && (
                    <span role="status" className="text-caption text-text-secondary empty:hidden">
                      {viewer.start && roomPlayback && !adActive ? (
                        <button
                          type="button"
                          className="font-semibold text-action hover:underline"
                          onClick={viewer.start}
                        >
                          Запустить видео
                        </button>
                      ) : matchingAnime ? (
                        <button
                          type="button"
                          className="font-semibold text-action hover:underline"
                          onClick={() => {
                            if (localSelected) resetPlayer();
                            selectDirectSource(matchingAnime, !localSelected);
                          }}
                        >
                          Выбрать серию комнаты в AniLiberty
                        </button>
                      ) : playerSource?.kind === 'embed' && !localSelected && !roomFile ? (
                        'Синхронизация — только для прямого видео и торрентов'
                      ) : (
                        issue ||
                        (room.binding !== binding && episodeMatches
                          ? 'Выберите релиз комнаты и соответствующую серию.'
                          : roomStartIssue || syncMessage)
                      )}
                    </span>
                  )}
                  <div className="media-player-source-picker min-w-0">
                    <PlaybackSourcePicker
                      embedSources={currentEmbedSources}
                      directSources={currentDirectSources}
                      selectedSource={selectedSource}
                      onTorrentOpenChange={setTorrentOpen}
                      torrentPanel={(close) => (
                        <LocalTorrentLaunch
                          roomFile={roomFile}
                          local={local}
                          open={torrentOpen}
                          onStart={() => {
                            setTorrentOpen(false);
                            close();
                            localChoiceMade.current = true;
                            localConfirmedBinding.current = null;
                            episodeRequestRef.current?.abort();
                            endSession();
                            setLocalSelected(true);
                            setLocalPaused(false);
                            setPlayerStatus('loading');
                          }}
                          mediaRef={media.mediaRef}
                          season={
                            usesEpisodePlayback(media)
                              ? selectedDirectEpisode?.seasonNumber
                              : undefined
                          }
                          episode={
                            usesEpisodePlayback(media) &&
                            selectedDirectEpisode?.seasonNumber !== undefined
                              ? selectedDirectEpisode.episodeNumber
                              : undefined
                          }
                        />
                      )}
                      torrentOpen={torrentOpen}
                      openRequest={sourcePickerRequest}
                      onEmbedSelect={selectEmbedSource}
                      onDirectSelect={selectDirectProvider}
                      isLoading={isInitialSourceSearch}
                      isSelectingSource={isSelectingSource}
                      align="end"
                    />
                  </div>
                </div>
              </div>

              <MediaPlayer
                key={accountKey}
                preferences={preferences}
                playbackAds={playbackAds}
                localPlayback={localSelected ? (local.playback ?? undefined) : undefined}
                onAdActive={setAdActive}
                roomPlayer={chatPlayer}
                onPlayer={room ? setChatPlayer : undefined}
                roomPlayback={roomPlayback}
                navigation={
                  room && (!canControl || !!issue) ? { pending: local.pending } : playerNavigation
                }
                loading={
                  localSelected ? (
                    <TorrentPreparation key={local.preparationId} state={local.preparationState} />
                  ) : undefined
                }
                selection={
                  localSelected &&
                  ((roomFile && local.snapshot?.state === 'awaiting_file' && !targetFile) ||
                    (!local.snapshot && !local.pending && !local.error)) ? (
                    <TorrentResumePrompt
                      episodic={usesEpisodePlayback(media)}
                      onSelect={() => setTorrentOpen(true)}
                    />
                  ) : undefined
                }
                mediaTitle={media.title}
                backdrop={media.backdrop}
                source={playerSource}
                isStarted={isPlayerStarted}
                isSelectingSource={isSelectingSource}
                shouldAutoPlay={
                  localSelected
                    ? !localPaused
                    : mediaSession?.state === 'playing' &&
                      (!roomPlayback ||
                        roomPlayback.room.owner ||
                        roomPlayback.room.playback.playing)
                }
                initialPositionSeconds={
                  localSelected
                    ? (local.playback?.position ?? 0)
                    : (mediaSession?.positionSeconds ?? 0)
                }
                status={
                  localSelected
                    ? localLaunchError
                      ? 'error'
                      : local.pending || !local.playback
                        ? 'loading'
                        : playerStatus
                    : directSourceUnconfirmed && isPlayerStarted
                      ? episodeAvailabilityPending
                        ? 'loading'
                        : 'error'
                      : playerStatus
                }
                onStart={loadPlayer}
                onReady={handlePlayerReady}
                onError={handlePlayerError}
                onPlay={() => {
                  if (localSelected) {
                    setLocalPaused(false);
                    if (
                      local.playback &&
                      !local.playback.signal.aborted &&
                      localConfirmedBinding.current === local.playback &&
                      currentLocalScope.current === localScope
                    )
                      resumeSession();
                    return;
                  }
                  if (mediaSession) resumeSession(mediaSession);
                }}
                onPause={() => {
                  if (localSelected) {
                    if (!local.pending) {
                      setLocalPaused(true);
                      if (
                        local.playback &&
                        !local.playback.signal.aborted &&
                        localConfirmedBinding.current === local.playback &&
                        currentLocalScope.current === localScope
                      )
                        pauseSession();
                    }
                    return;
                  }
                  if (mediaSession) pauseSession(mediaSession);
                }}
                onProgress={(position, duration, reason) => {
                  if (localSelected) {
                    const binding = local.playback;
                    if (
                      !binding ||
                      binding.signal.aborted ||
                      local.pending ||
                      localBinding.current !== binding ||
                      currentLocalScope.current !== localScope
                    )
                      return;
                    if (localConfirmedBinding.current !== binding) {
                      localConfirmedBinding.current = binding;
                      const row = localFiles.find((row) => row.file.ref === binding.fileRef);
                      startSession({
                        mediaRef: media.mediaRef,
                        mediaSnapshot: {
                          title: media.title,
                          slug: media.slug,
                          artwork: media.poster,
                        },
                        sourceRef: LOCAL_PLAYBACK_SOURCE_REF,
                        episode: row?.episode ?? null,
                        positionSeconds: position,
                        durationSeconds: duration,
                      });
                      if (localPaused) pauseSession();
                    }
                    updateProgress(position, duration, reason);
                    return;
                  }
                  if (mediaSession) updateProgress(position, duration, reason, mediaSession);
                }}
                onRetry={
                  localSelected
                    ? () => {
                        if (local.snapshot?.selectedFileRef)
                          void selectLocalFile(local.snapshot.selectedFileRef);
                        else setTorrentOpen(true);
                      }
                    : directSourceUnconfirmed
                      ? () => void retryEpisodeAvailability()
                      : retainedDirectPlayback
                        ? () =>
                            restartDirectPlayback(
                              refreshedDirectSource ?? retainedDirectPlayback.source,
                            )
                        : loadPlayer
                }
                onSelectAnotherSource={
                  alternativePanel
                    ? () => setSourcePickerRequest({ panel: alternativePanel })
                    : undefined
                }
                errorDescription={
                  (localSelected ? localLaunchError : null) ??
                  (directSourceUnconfirmed
                    ? 'Не удалось подготовить выбранный источник. Повторите поиск или выберите другой.'
                    : undefined)
                }
                emptyState={playerEmptyState}
                embedded
                directControls={
                  !localSelected && selectedDirectSource
                    ? {
                        tracks: directTracks.map((track) => ({
                          value: track.key,
                          label: track.label,
                          language: track.sources[0]?.translation?.language,
                        })),
                        selectedTrackKey: selectedDirectTrackKey,
                        qualities: directQualities.map((quality) => ({
                          value: quality.key,
                          label: quality.label,
                        })),
                        selectedQualityKey: selectedDirectQualityKey,
                        onSelectionChange: (trackKey, qualityKey, position, intent) => {
                          const source = getAvailableDirectSourceForPlaybackPreference(
                            currentDirectSources,
                            trackKey,
                            qualityKey,
                          );
                          if (!source || source.sourceRef === selectedDirectSource.sourceRef)
                            return false;
                          if (trackKey) setPreferredDirectTrackKey(trackKey);
                          selectDirectSource(source, true, position, intent);
                        },
                      }
                    : undefined
                }
              />
            </div>
            {room && chatSlot && (
              <RoomChat key={room.id} room={room} slot={chatSlot} chatPlayer={chatPlayer} />
            )}
          </div>
        </div>

        {media.description && (
          <section className="media-view-details min-w-0">
            <MediaDescriptionPanel compact>
              <p
                className={[
                  'mt-2 text-body text-text-secondary',
                  isDescriptionExpanded ? '' : 'line-clamp-4 sm:line-clamp-none',
                ].join(' ')}
              >
                {media.description}
              </p>
              <button
                type="button"
                className="mt-2 text-sm font-semibold text-text-primary transition-colors hover:text-watermark sm:hidden"
                onClick={() => setIsDescriptionExpanded((current) => !current)}
                aria-expanded={isDescriptionExpanded}
              >
                {isDescriptionExpanded ? 'Свернуть' : 'Подробнее'}
              </button>
            </MediaDescriptionPanel>
          </section>
        )}

        {!kids && (
          <div className="media-view-community min-w-0 space-y-6">
            <MediaRecommendations mediaRef={media.mediaRef} />
            <MediaCommunity media={media} />
          </div>
        )}
      </div>
    </div>
  );
}
