import { connectPlayback, type RoomPlayback } from '@/features/rooms/playback';
import type { MediaSourceOption } from '@/entities/media-source';
import type { SelectOption } from '@/shared';
import { createAdStatistics, playerAdEvents, type PlaybackAds } from '@/entities/playback-ads';
import { WatchingContext } from '@/features/friends/WatchingContext';
import { useLayoutEffect, useRef, useContext } from 'react';
import { reportPlaybackStart } from '@/shared/lib/yandexMetrika';
import {
  type HostResult,
  type PlayerAdEvent,
  type PlayerEvent,
  type PlayerNavigation,
  type PlayerSource,
  type PreferencesAdapter,
  type YanePlayerElement,
} from '@yaneart/yaneplayer';
import '@yaneart/yaneplayer';
import { bindAutomaticPictureInPicture } from '../model/automaticPictureInPicture';
import { useAniLibertyPlaybackUrl } from '../model/useAniLibertyPlaybackUrl';
import {
  createLocalTrackStream,
  localTrackSource,
  preferredLocalTrack,
  type LocalPlayback,
} from '@/features/companion';

export type MediaVideoDirectControls = {
  tracks: readonly (SelectOption & { language?: string })[];
  selectedTrackKey: string | null;
  qualities: readonly SelectOption[];
  selectedQualityKey: string | null;
  onSelectionChange: (
    trackKey: string | null,
    qualityKey: string | null,
    positionSeconds: number,
    intent: 'playing' | 'paused',
  ) => void | false;
};

type MediaVideoRendererProps = {
  source: MediaSourceOption;
  mediaTitle: string;
  shouldAutoPlay: boolean;
  initialPositionSeconds: number;
  directControls?: MediaVideoDirectControls;
  localPlayback?: LocalPlayback;
  preferences?: PreferencesAdapter;
  onPlayer?: (player: HTMLElement | null) => void;
  roomPlayback?: RoomPlayback;
  onAdActive?: (active: boolean) => void;
  navigation?: PlayerNavigation;
  playbackAds?: PlaybackAds;
  onReady: () => void;
  onError: () => void;
  onPlay: () => void;
  onPause: () => void;
  onProgress: (
    positionSeconds: number,
    durationSeconds: number | undefined,
    reason: 'periodic' | 'metadata' | 'seek' | 'pause' | 'ended',
  ) => void;
};

// App callbacks select URLs/sessions; yanePlayer owns media, controls and command intent.
export function MediaVideoRenderer(props: MediaVideoRendererProps) {
  const { onPlayer } = props;
  const setWatching = useContext(WatchingContext);
  useLayoutEffect(() => () => setWatching?.(undefined), [setWatching, props.mediaTitle]);
  const playbackUrl = useAniLibertyPlaybackUrl(props.source);
  const containerRef = useRef<HTMLDivElement>(null);
  const elementRef = useRef<YanePlayerElement | null>(null);
  const propsRef = useRef(props);
  const pendingRef = useRef<((result?: HostResult) => void) | null>(null);
  const loadedRevisionRef = useRef<string | null>(null);
  const loadedMediaRef = useRef<{ sourceRef: string; url: string } | null>(null);
  const resolvingUrlRef = useRef(false);
  const torrentAudioRef = useRef<string | null>(null);
  const torrentTextRef = useRef<{
    text: PlayerEvent['snapshot']['textTracks'][number] | null;
  } | null>(null);
  const localStreamRef = useRef<ReturnType<typeof createLocalTrackStream> | null>(null);
  const appliedLocalRef = useRef<LocalPlayback | null>(null);
  const localCommandRef = useRef(false);
  const navigationPendingRef = useRef(false);
  const loadedSourceIdRef = useRef<string | null>(null);
  const loadedLaunchRef = useRef<string | null>(null);
  const waitingLaunchRef = useRef<string | null>(null);
  const initializingRef = useRef<{ position: number; preroll: boolean } | null>(null);
  const adStatisticsRef = useRef<ReturnType<typeof createAdStatistics>>(null);
  const syncRef = useRef<() => void>(() => undefined);
  const settleSourceRef = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    resolvingUrlRef.current = playbackUrl === undefined;
    propsRef.current = props;
  });

  const roomId = props.roomPlayback?.room.id;
  useLayoutEffect(() => {
    if (!roomId) return;
    const timer = window.setInterval(() => syncRef.current(), 250);
    return () => window.clearInterval(timer);
  }, [roomId]);

  useLayoutEffect(() => {
    const player = document.createElement('yane-player');
    elementRef.current = player;
    const localStream = createLocalTrackStream(
      player,
      (source, position, signal, textDelay) =>
        propsRef.current.localPlayback?.report(source, position, signal, textDelay) ??
        Promise.resolve(),
    );
    localStreamRef.current = localStream;
    player.lang = 'ru';
    player.className = 'media-video-player';
    player.preferences = propsRef.current.preferences;
    let disposed = false;
    let ready = false;
    let readyRevision: string | null = null;
    let notifiedRevision: string | null = null;
    let previousPlayback = 'idle';
    let previousIntent: PlayerEvent['snapshot']['intent'] = 'paused';
    let seeking = false;
    let advancedRevision: string | null = null;
    let playingAtEnd = false;
    let midrollRunning = false;
    let confirmed: {
      position: number;
      duration: number | undefined;
      props: MediaVideoRendererProps;
    } | null = null;
    const changingLaunch = () => {
      const launch = propsRef.current.playbackAds?.launch;
      return launch !== undefined && launch !== loadedLaunchRef.current;
    };
    const flush = () => {
      if (!confirmed) return;
      confirmed.props.onProgress(confirmed.position, confirmed.duration, 'pause');
      confirmed.props.onPause();
    };
    const report = (
      event: PlayerEvent,
      reason: Parameters<MediaVideoRendererProps['onProgress']>[2],
    ) => {
      const { snapshot } = event;
      const captionsOnly =
        snapshot.pending?.type === 'text' ||
        (propsRef.current.localPlayback &&
          snapshot.captions?.status === 'loading' &&
          snapshot.playback === 'playing' &&
          snapshot.selection?.audioId === torrentAudioRef.current);
      if (
        initializingRef.current ||
        propsRef.current.navigation?.pending ||
        snapshot.source?.revision !== loadedRevisionRef.current ||
        (snapshot.pending && !captionsOnly) ||
        snapshot.positionSeconds === null
      )
        return;
      confirmed = {
        position: snapshot.positionSeconds,
        duration: snapshot.durationSeconds ?? undefined,
        props: propsRef.current,
      };
      propsRef.current.onProgress(
        snapshot.positionSeconds,
        snapshot.durationSeconds ?? undefined,
        reason,
      );
    };
    const canCountPlayback = (snapshot: PlayerEvent['snapshot']) =>
      !initializingRef.current &&
      !propsRef.current.navigation?.pending &&
      !snapshot.navigation?.pending &&
      (!snapshot.pending || snapshot.pending.type === 'text') &&
      snapshot.playback === 'playing' &&
      snapshot.intent === 'playing';

    const trackMidroll = (event: PlayerEvent, revision: string) => {
      const midroll = propsRef.current.playbackAds?.midroll;
      if (!midroll) return;
      const { snapshot } = event;
      const position = snapshot.positionSeconds;
      const rate = snapshot.playbackRate;
      if (!canCountPlayback(snapshot) || position === null || !(rate > 0)) {
        midroll.clock.suspend();
        return;
      }
      const due = midroll.clock.sample({ revision, position, rate }, midroll.intervalSeconds);
      if (!due || snapshot.pending) return;

      midrollRunning = true;
      // Player state events are synchronous. Let the current state update finish first.
      queueMicrotask(async () => {
        const current = player.runtime?.getSnapshot();
        let attempted = false;
        let played = false;
        let statistics: ReturnType<typeof createAdStatistics> = null;
        try {
          if (
            disposed ||
            changingLaunch() ||
            resolvingUrlRef.current ||
            propsRef.current.playbackAds?.midroll?.clock !== midroll.clock ||
            !current ||
            JSON.stringify(current.source) !== revision ||
            current.source?.revision !== loadedRevisionRef.current ||
            current.pending ||
            current.positionSeconds === null ||
            !canCountPlayback(current)
          )
            return;
          report({ ...event, snapshot: current }, 'periodic');
          attempted = true;
          statistics = createAdStatistics('midroll', propsRef.current.playbackAds?.clipIds);
          adStatisticsRef.current = statistics;
          played = await player.playAdBreak(midroll.adBreak);
        } catch {
          // A rejected break should leave content playback available.
        } finally {
          if (adStatisticsRef.current === statistics) adStatisticsRef.current = null;
          if (attempted) midroll.clock.finish(played);
          else midroll.clock.suspend();
          if (attempted) synchronize = connectPlayback(player);
          midrollRunning = false;
          if (!disposed) propsRef.current.onAdActive?.(false);
          if (!disposed) settleSourceRef.current();
        }
      });
    };
    let synchronize = connectPlayback(player);
    syncRef.current = () => {
      const { roomPlayback, source, navigation } = propsRef.current;
      if (!roomPlayback || disposed) return;
      if (midrollRunning || initializingRef.current?.preroll) {
        roomPlayback.status?.('ad');
        return;
      }
      if (
        changingLaunch() ||
        resolvingUrlRef.current ||
        initializingRef.current ||
        navigation?.pending
      ) {
        roomPlayback.status?.('loading');
        return;
      }
      const snapshot = player.runtime?.getSnapshot();
      if (snapshot && snapshot.source?.revision === loadedRevisionRef.current)
        synchronize(roomPlayback, source, snapshot);
      else roomPlayback.status?.('loading');
    };
    const onState = ({ detail: event }: CustomEvent<PlayerEvent>) => {
      if (
        disposed ||
        changingLaunch() ||
        resolvingUrlRef.current ||
        propsRef.current.navigation?.pending ||
        event.source?.id !== loadedSourceIdRef.current ||
        event.source?.revision !== loadedRevisionRef.current
      ) {
        propsRef.current.playbackAds?.midroll?.clock.suspend();
        return;
      }
      const { snapshot } = event;
      const identity = JSON.stringify(snapshot.source);
      localStream.update(snapshot);
      if (initializingRef.current?.preroll || midrollRunning) return;
      trackMidroll(event, identity);
      // Initial track restoration can still be fetching captions after video
      // starts. Release the app's loading overlay without confirming progress
      // or pause/seek intent until initialization actually settles.
      if (
        notifiedRevision !== identity &&
        ['ready', 'playing', 'paused'].includes(snapshot.playback) &&
        (!snapshot.pending ||
          snapshot.pending.type === 'text' ||
          (snapshot.captions?.status === 'loading' &&
            snapshot.playback === 'playing' &&
            snapshot.selection?.audioId === torrentAudioRef.current))
      ) {
        notifiedRevision = identity;
        propsRef.current.onReady();
      }
      if (initializingRef.current) return;
      if (propsRef.current.roomPlayback) queueMicrotask(syncRef.current);
      if (canCountPlayback(snapshot)) reportPlaybackStart();
      if (snapshot.playback === 'playing') {
        playingAtEnd = true;
        setWatching?.(propsRef.current.mediaTitle);
      }
      if (
        snapshot.playback === 'paused' &&
        (snapshot.durationSeconds === null ||
          (snapshot.positionSeconds ?? 0) < snapshot.durationSeconds - 0.5)
      )
        playingAtEnd = false;
      if (identity !== readyRevision) {
        readyRevision = identity;
        ready = false;
        previousPlayback = 'idle';
      }
      if (snapshot.pending?.type === 'source') ready = false;
      if (snapshot.pending?.type === 'seek') seeking = true;
      if (
        !ready &&
        !snapshot.pending &&
        ['ready', 'playing', 'paused'].includes(snapshot.playback)
      ) {
        ready = true;
        report(event, 'metadata');
      }
      if (seeking && !snapshot.pending) {
        report(event, 'seek');
        seeking = false;
      }
      if (
        snapshot.playback !== previousPlayback ||
        (snapshot.playback === 'paused' && snapshot.intent !== previousIntent)
      ) {
        if (snapshot.playback === 'playing' && !propsRef.current.navigation?.pending)
          propsRef.current.onPlay();
        if (
          snapshot.playback === 'paused' &&
          ready &&
          snapshot.intent === 'paused' &&
          !propsRef.current.navigation?.pending
        ) {
          report(event, 'pause');
          propsRef.current.onPause();
        }
        previousPlayback = snapshot.playback;
      }
      previousIntent = snapshot.intent;
    };
    settleSourceRef.current = () => {
      const snapshot = player.runtime?.getSnapshot();
      if (snapshot?.source)
        onState({
          detail: { type: 'statechange', source: snapshot.source, snapshot },
        } as CustomEvent<PlayerEvent>);
    };
    const onPosition = ({ detail: event }: CustomEvent<PlayerEvent>) => {
      if (
        disposed ||
        changingLaunch() ||
        resolvingUrlRef.current ||
        propsRef.current.navigation?.pending ||
        event.source?.id !== loadedSourceIdRef.current ||
        event.source?.revision !== loadedRevisionRef.current
      )
        return;
      localStream.update(event.snapshot);
      if (initializingRef.current?.preroll || midrollRunning) return;
      report(event, event.snapshot.playback === 'ended' ? 'ended' : seeking ? 'seek' : 'periodic');
      if (!event.snapshot.pending) seeking = false;
    };
    const onError = ({ detail: event }: CustomEvent<PlayerEvent>) => {
      if (
        disposed ||
        changingLaunch() ||
        resolvingUrlRef.current ||
        event.source?.id !== loadedSourceIdRef.current ||
        event.source?.revision !== loadedRevisionRef.current
      )
        return;
      // Autoplay denial and command/platform errors keep explicit controls usable.
      if (
        event.snapshot.playback === 'error' &&
        !localCommandRef.current &&
        !propsRef.current.navigation?.pending
      )
        propsRef.current.onError();
    };
    const onEnded = ({ detail: event }: CustomEvent<PlayerEvent>) => {
      if (
        disposed ||
        changingLaunch() ||
        resolvingUrlRef.current ||
        event.source?.id !== loadedSourceIdRef.current ||
        event.source?.revision !== loadedRevisionRef.current ||
        initializingRef.current ||
        event.snapshot.pending
      )
        return;
      const { snapshot } = event;
      const atEnd =
        snapshot.durationSeconds !== null &&
        (snapshot.positionSeconds ?? 0) >= snapshot.durationSeconds - 0.5;
      setWatching?.(undefined);
      if (
        propsRef.current.localPlayback &&
        propsRef.current.navigation?.autoAdvance &&
        propsRef.current.navigation.next &&
        playingAtEnd &&
        atEnd &&
        advancedRevision !== JSON.stringify(snapshot.source)
      ) {
        advancedRevision = JSON.stringify(snapshot.source);
        propsRef.current.onPlay();
        void player.navigate('next').catch(() => {
          /* The navigation menu owns retry. */
        });
      }
    };
    player.addEventListener('yp-statechange', onState);
    player.addEventListener('yp-positionchange', onPosition);
    player.addEventListener('yp-error', onError);
    player.addEventListener('yp-ended', onEnded);
    const onAdStart = () => {
      propsRef.current.onAdActive?.(true);
      if (initializingRef.current?.preroll && !changingLaunch()) propsRef.current.onReady();
    };
    player.addEventListener('yp-adstart', onAdStart);
    const onAdStatistics = ({ detail }: CustomEvent<PlayerAdEvent>) =>
      adStatisticsRef.current?.(detail);
    for (const name of playerAdEvents) player.addEventListener(name, onAdStatistics);
    player.host = {
      execute(command, context) {
        const current = propsRef.current;
        if (current.localPlayback) {
          const binding = current.localPlayback;
          localCommandRef.current = true;
          return binding
            .execute(command, context)
            .then((result) => {
              context.signal.throwIfAborted();
              if (disposed || propsRef.current.localPlayback !== binding)
                throw new DOMException('Source changed', 'AbortError');
              if (!result.source) {
                if (result.retainedSource) {
                  binding.source = result.retainedSource;
                  torrentAudioRef.current = result.audioId;
                  localStream.configure(result.retainedSource);
                }
                return {
                  selection: { audioId: result.audioId },
                  audioRendition: result.audioRendition,
                };
              }
              const descriptor = localTrackSource(result.source);
              loadedRevisionRef.current = descriptor.revision;
              loadedSourceIdRef.current = descriptor.id;
              torrentAudioRef.current = result.audioId;
              localStream.configure(result.source);
              return { source: descriptor, selection: { audioId: result.audioId } };
            })
            .finally(() => {
              localCommandRef.current = false;
            });
        }
        const controls = current.directControls;
        const audioId = command.target.audioId ?? controls?.selectedTrackKey ?? null;
        const qualityId = command.target.qualityId ?? controls?.selectedQualityKey ?? null;
        if (
          controls &&
          audioId === controls.selectedTrackKey &&
          qualityId === controls.selectedQualityKey
        ) {
          return Promise.resolve({ selection: { audioId, qualityId } });
        }
        // Save confirmed position before the app replaces its source/session.
        if (context.positionSeconds !== null && !initializingRef.current && !midrollRunning) {
          current.onProgress(
            context.positionSeconds,
            player.runtime?.getSnapshot().durationSeconds ?? undefined,
            'pause',
          );
        }
        return new Promise<HostResult>((resolve, reject) => {
          const finish = (result?: HostResult) => {
            clearTimeout(timeout);
            context.signal.removeEventListener('abort', abort);
            pendingRef.current = null;
            if (result) resolve(result);
            else reject(new DOMException('Playback change cancelled', 'AbortError'));
          };
          const abort = () => finish();
          const timeout = setTimeout(() => {
            finish();
            if (!disposed) propsRef.current.onError();
          }, 30_000);
          context.signal.addEventListener('abort', abort, { once: true });
          if (context.signal.aborted) return abort();
          pendingRef.current = finish;
          try {
            if (
              !controls ||
              (command.type !== 'audio' && command.type !== 'quality') ||
              controls.onSelectionChange(
                audioId,
                qualityId,
                initializingRef.current?.position ?? context.positionSeconds ?? 0,
                context.intent,
              ) === false
            )
              finish();
          } catch {
            finish();
          }
        });
      },
    };
    containerRef.current!.append(player);
    const unbindPictureInPicture = bindAutomaticPictureInPicture(player);
    // yanePlayer's shortcut rule only covers buttons inside its shadow tree.
    if (player.shadowRoot) {
      const style = document.createElement('style');
      style.textContent = `
        [data-shortcut-focus] slot[name="controls"]::slotted([data-yp-control]:focus-visible) {
          outline: none !important;
        }
      `;
      player.shadowRoot.append(style);
    }
    window.addEventListener('pagehide', flush);
    return () => {
      disposed = true;
      unbindPictureInPicture?.();
      propsRef.current.onAdActive?.(false);
      propsRef.current.playbackAds?.midroll?.clock.suspend();
      flush();
      window.removeEventListener('pagehide', flush);
      localStream.dispose();
      localStreamRef.current = null;
      player.removeEventListener('yp-statechange', onState);
      player.removeEventListener('yp-positionchange', onPosition);
      player.removeEventListener('yp-error', onError);
      player.removeEventListener('yp-ended', onEnded);
      player.removeEventListener('yp-adstart', onAdStart);
      for (const name of playerAdEvents) player.removeEventListener(name, onAdStatistics);
      adStatisticsRef.current = null;
      pendingRef.current?.();
      player.remove(); // disconnect disposes transport/workers
      elementRef.current = null;
      loadedRevisionRef.current = null;
      loadedMediaRef.current = null;
      loadedSourceIdRef.current = null;
      loadedLaunchRef.current = null;
      waitingLaunchRef.current = null;
      initializingRef.current = null;
      appliedLocalRef.current = null;
      localCommandRef.current = false;
      torrentAudioRef.current = null;
      torrentTextRef.current = null;
    };
  }, [setWatching]);

  useLayoutEffect(() => {
    onPlayer?.(elementRef.current);
    return () => onPlayer?.(null);
  }, [onPlayer, setWatching]);

  useLayoutEffect(() => {
    if (playbackUrl === undefined) return;
    if (playbackUrl === null) {
      props.onError();
      return;
    }
    const player = elementRef.current!;
    const { source, directControls: controls } = props;
    const local = props.localPlayback;
    const launch = props.playbackAds?.launch;
    const newLaunch = launch && loadedLaunchRef.current !== launch;
    const navigationSettled = navigationPendingRef.current && !props.navigation?.pending;
    navigationPendingRef.current = !!props.navigation?.pending;
    const descriptor: PlayerSource = local
      ? localTrackSource(local.source)
      : {
          id: 'media',
          revision: JSON.stringify([
            source.sourceRef,
            playbackUrl === source.url ? source.url : [source.url, playbackUrl],
            controls?.tracks,
            controls?.qualities,
          ]),
          kind: source.kind as 'mp4' | 'hls',
          src: playbackUrl,
          ...(source.kind === 'hls' ? { hlsRedirects: 'follow' as const } : {}),
          // VideoHUB serves native MP4 without CORS response headers.
          ...(source.kind === 'mp4' && source.provider === 'videohub-streaming'
            ? { crossOrigin: null }
            : {}),
          title: props.mediaTitle,
          audioTracks: controls?.tracks.map(({ value, label, language }) => ({
            id: value,
            label,
            language,
          })),
          qualities: controls?.qualities.map(({ value, label }) => ({ id: value, label })),
          capabilities: {
            audio: controls && controls.tracks.length > 1 ? 'host' : 'transport',
            quality: controls && controls.qualities.length > 1 ? 'host' : 'transport',
            autoQuality: false,
          },
        };
    if (local && props.navigation?.pending && !torrentTextRef.current) {
      const snapshot = player.runtime?.getSnapshot();
      torrentTextRef.current = {
        text: snapshot?.textTracks?.find((track) => track.id === snapshot.selection.textId) ?? null,
      };
    }
    if (
      !props.navigation?.pending &&
      loadedSourceIdRef.current === descriptor.id &&
      loadedRevisionRef.current === descriptor.revision
    )
      torrentTextRef.current = null;
    player.label = `Плеер ${source.label}: ${props.mediaTitle}`;
    // A rolling HLS window emits media EOF before the episode finishes.
    // Only the confirmed absolute episode end may advance torrent files.
    player.navigation = local
      ? { ...props.navigation, autoAdvance: false }
      : (props.navigation ?? {});
    const timeout = local ? 125_000 : 15_000;
    if (player.commandTimeoutMs !== timeout) player.commandTimeoutMs = timeout;
    if (!newLaunch && local && appliedLocalRef.current === local) {
      if (navigationSettled) settleSourceRef.current();
      return;
    }
    if (
      !newLaunch &&
      loadedSourceIdRef.current === descriptor.id &&
      loadedRevisionRef.current === descriptor.revision
    )
      return;
    const sameMedia =
      !newLaunch && !local && loadedMediaRef.current?.sourceRef === source.sourceRef;
    const current = sameMedia ? player.runtime?.getSnapshot() : undefined;
    // Refreshing the available tracks would reset the transport. Defer it while the user watches.
    if (
      sameMedia &&
      loadedMediaRef.current?.url === playbackUrl &&
      !pendingRef.current &&
      current?.intent === 'playing' &&
      current.playback !== 'error' &&
      current.playback !== 'ended'
    )
      return;

    const replaceFromHost = !newLaunch && pendingRef.current;
    const adBreak = replaceFromHost ? null : props.playbackAds?.takePreroll();
    if (props.playbackAds && adBreak === undefined) {
      if (launch && loadedSourceIdRef.current && waitingLaunchRef.current !== launch) {
        waitingLaunchRef.current = launch;
        void player.pause().catch(() => undefined);
      }
      return;
    }
    if (newLaunch) pendingRef.current?.();

    const retainedPosition = sameMedia
      ? ((!current?.pending ? current?.positionSeconds : null) ?? initializingRef.current?.position)
      : null;
    const torrentTracks =
      local && appliedLocalRef.current ? player.runtime?.getSnapshot() : undefined;
    const previousText = torrentTextRef.current
      ? torrentTextRef.current.text
      : torrentTracks?.textTracks?.find((track) => track.id === torrentTracks.selection.textId);
    const localIntent =
      local &&
      appliedLocalRef.current?.signal === local.signal &&
      torrentTracks?.playback !== 'ended'
        ? torrentTracks?.intent
        : undefined;
    torrentTextRef.current = null;
    loadedRevisionRef.current = descriptor.revision;
    loadedSourceIdRef.current = descriptor.id;
    if (launch) loadedLaunchRef.current = launch;
    appliedLocalRef.current = local ?? null;
    if (!sameMedia) setWatching?.(undefined);
    loadedMediaRef.current = { sourceRef: source.sourceRef, url: playbackUrl };
    if (local) localStreamRef.current?.configure(local.source);
    else localStreamRef.current?.dispose();
    if (replaceFromHost) {
      replaceFromHost({
        source: descriptor,
        selection: {
          audioId: controls?.selectedTrackKey ?? null,
          qualityId: controls?.selectedQualityKey ?? null,
        },
      });
    } else {
      torrentAudioRef.current = local?.audioId ?? null;
      const initial = {
        preroll: !!adBreak,
        position: local ? local.position : (retainedPosition ?? props.initialPositionSeconds),
      };
      initializingRef.current = initial;
      const statistics = adBreak ? createAdStatistics('preroll', props.playbackAds?.clipIds) : null;
      adStatisticsRef.current = statistics;
      void player
        .setSource(descriptor, {
          positionSeconds: initial.position,
          intent: current?.intent ?? localIntent ?? (props.shouldAutoPlay ? 'playing' : 'paused'),
          ...(local ? { trackPreferences: { text: null } } : {}),
          ...(adBreak ? { adBreak } : {}),
        })
        .then(async () => {
          if (adStatisticsRef.current === statistics) adStatisticsRef.current = null;
          if (
            initializingRef.current !== initial ||
            loadedSourceIdRef.current !== descriptor.id ||
            loadedRevisionRef.current !== descriptor.revision
          )
            return;
          if (initial.preroll) {
            initial.preroll = false;
            propsRef.current.onAdActive?.(false);
            settleSourceRef.current();
          }
          const selection = player.runtime?.getSnapshot().selection;
          if (local && !selection?.audioId) await player.selectAudio(local.audioId);
          if (
            controls?.selectedTrackKey &&
            descriptor.capabilities?.audio === 'host' &&
            !selection?.audioId
          )
            await player.selectAudio(controls.selectedTrackKey);
          if (controls?.selectedQualityKey && descriptor.capabilities?.quality === 'host')
            await player.selectQuality(controls.selectedQualityKey);
          if (local && initializingRef.current === initial) {
            // Position and audio are ready. Captions are an independent choice;
            // their failure must not abort startup or defer the initial seek.
            initializingRef.current = null;
            settleSourceRef.current();
          }
          if (local && !torrentTracks) {
            const preference = local
              ? local.textPreference
              : (
                  await props.preferences
                    ?.load({ signal: new AbortController().signal })
                    .catch(() => null)
                )?.tracks?.text;
            if (!preference) return;
            const target = preferredLocalTrack(
              player.runtime?.getSnapshot().textTracks ?? [],
              preference.languages,
              preference,
            );
            if (
              target &&
              loadedSourceIdRef.current === descriptor.id &&
              loadedRevisionRef.current === descriptor.revision
            )
              await player.selectText(target.id);
          }
          if (local && previousText) {
            const target = player.runtime
              ?.getSnapshot()
              .textTracks.find(
                (track) =>
                  track.available !== false &&
                  track.label === previousText.label &&
                  track.language === previousText.language &&
                  !!track.forced === !!previousText.forced &&
                  !!track.sdh === !!previousText.sdh,
              );
            if (
              target &&
              loadedSourceIdRef.current === descriptor.id &&
              loadedRevisionRef.current === descriptor.revision
            )
              await player.selectText(target.id);
          }
        })
        .catch(() => {
          /* yp-error carries normalized fatal errors. */
        })
        .finally(() => {
          if (adStatisticsRef.current === statistics) adStatisticsRef.current = null;
          if (initializingRef.current === initial) {
            if (initial.preroll) propsRef.current.onAdActive?.(false);
            initializingRef.current = null;
            settleSourceRef.current();
          }
        });
    }
  });

  return <div ref={containerRef} className="absolute inset-0 z-0 size-full bg-black" />;
}
