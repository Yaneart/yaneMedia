import { RoomReactions } from '@/features/rooms/RoomReactions';
import type { RoomPlayback } from '@/features/rooms/playback';
import { MediaBackdropArtwork, type MediaArtwork } from '@/entities/media';
import {
  getMediaSourcePlaybackIssue,
  type MediaSourceOption,
  type MediaSourcePlaybackIssue,
} from '@/entities/media-source';
import { ErrorState, IconButton, PlayIcon, Spinner } from '@/shared';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PlayerNavigation, PreferencesAdapter } from '@yaneart/yaneplayer';
import type { LocalPlayback } from '@/features/companion';
import type { PlaybackAds } from '@/entities/playback-ads';

import {
  MediaVideoRenderer,
  type MediaVideoDirectControls,
  type TorrentVideoTimeline,
} from './MediaVideoRenderer';

export type MediaPlayerStatus = 'loading' | 'ready' | 'error';

export type MediaPlayerEmptyState = {
  title: string;
  description: string;
  visualCode: string;
  visualLabel: string;
};

export type MediaPlayerProps = {
  mediaTitle: string;
  backdrop?: MediaArtwork;
  source?: MediaSourceOption;
  isStarted: boolean;
  isSelectingSource?: boolean;
  shouldAutoPlay: boolean;
  initialPositionSeconds: number;
  status: MediaPlayerStatus;
  onStart: () => void;
  onReady: () => void;
  onError: () => void;
  onPlay: () => void;
  onPause: () => void;
  onProgress: (
    positionSeconds: number,
    durationSeconds?: number | null,
    reason?: 'periodic' | 'metadata' | 'seek' | 'pause' | 'ended',
  ) => void;
  onRetry?: () => void;
  onSelectAnotherSource?: () => void;
  errorDescription?: string;
  emptyState?: MediaPlayerEmptyState;
  embedded?: boolean;
  directControls?: MediaVideoDirectControls;
  torrentTimeline?: TorrentVideoTimeline;
  localPlayback?: LocalPlayback;
  preferences?: PreferencesAdapter;
  roomPlayer?: HTMLElement | null;
  onPlayer?: (player: HTMLElement | null) => void;
  roomPlayback?: RoomPlayback;
  onAdActive?: (active: boolean) => void;
  navigation?: PlayerNavigation;
  playbackAds?: PlaybackAds;
  selection?: ReactNode;
  loading?: ReactNode;
};

type PlaybackIssueContent = {
  title: string;
  description: string;
  visualCode: string;
  visualLabel: string;
};

const playbackIssueContent: Record<MediaSourcePlaybackIssue, PlaybackIssueContent> = {
  expired: {
    title: 'Ссылка устарела',
    description: 'Мы попробуем подобрать новый вариант просмотра.',
    visualCode: '↻',
    visualLabel: 'Обновление',
  },
  'region-locked': {
    title: 'Просмотр недоступен в вашем регионе',
    description: 'Выберите другой вариант просмотра, если он доступен.',
    visualCode: '—',
    visualLabel: 'Ограничение доступа',
  },
  'account-required': {
    title: 'Требуется дополнительный доступ',
    description: 'Этот вариант нельзя открыть без дополнительного доступа. Выберите другой.',
    visualCode: 'i',
    visualLabel: 'Ограничение доступа',
  },
  'temporarily-unavailable': {
    title: 'Источник временно недоступен',
    description: 'Выберите другой вариант или вернитесь немного позже.',
    visualCode: '…',
    visualLabel: 'Временно недоступен',
  },
  'browser-unsupported': {
    title: 'Этот вариант нельзя открыть в браузере',
    description: 'Выберите другой доступный вариант просмотра.',
    visualCode: '×',
    visualLabel: 'Не поддерживается',
  },
};

function getSourceDescription(source: MediaSourceOption) {
  return [source.translation?.title, source.quality?.label].filter(Boolean).join(' · ');
}

const friendlyStateClassName = [
  'w-full max-w-xl rounded-card border border-white/15',
  'bg-black/40 px-3 py-3 shadow-overlay backdrop-blur-md min-[360px]:px-5 min-[360px]:py-5 sm:px-6',
].join(' ');

export function MediaPlayer({
  mediaTitle,
  backdrop,
  source,
  isStarted,
  isSelectingSource = false,
  shouldAutoPlay,
  initialPositionSeconds,
  status,
  onStart,
  onReady,
  onError,
  onPlay,
  onPause,
  onProgress,
  onRetry,
  onSelectAnotherSource,
  errorDescription,
  emptyState,
  embedded = false,
  directControls,
  torrentTimeline,
  localPlayback,
  preferences,
  onAdActive,
  roomPlayer,
  onPlayer,
  roomPlayback,
  navigation,
  playbackAds,
  selection,
  loading,
}: MediaPlayerProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const videoFrame = useRef<HTMLDivElement>(null);
  const previousScrollRef = useRef<number | null>(null);
  const beforeTheater = useRef<DOMRect | null>(null);
  const [theater, setTheater] = useState(false);

  useEffect(() => {
    const section = sectionRef.current!;
    const change = (event: Event) => {
      const expanded = (event as CustomEvent<{ theater: boolean }>).detail.theater;
      beforeTheater.current = videoFrame.current?.getBoundingClientRect() ?? null;
      if (expanded && previousScrollRef.current === null) {
        previousScrollRef.current = section.closest('main')?.scrollTop ?? null;
      }
      setTheater(expanded);
    };
    section.addEventListener('yp-theaterchange', change);
    return () => section.removeEventListener('yp-theaterchange', change);
  }, []);

  useEffect(() => {
    if (!isStarted || source?.kind === 'embed' || status === 'error') setTheater(false);
  }, [isStarted, source?.kind, status]);

  useLayoutEffect(() => {
    if (!theater || !isStarted || source?.kind === 'embed') return;
    const section = sectionRef.current!;
    const frame = section.closest<HTMLElement>('.media-player-frame');
    const scroller = section.closest('main');
    if (!frame || !scroller) return;
    const playback = frame.closest<HTMLElement>('.media-view-playback') ?? section;
    const desktop = window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)');
    const previousScroll = previousScrollRef.current ?? scroller.scrollTop;
    let aligned = false;
    const align = () => {
      if (!desktop.matches) {
        playback.style.removeProperty('--media-theater-height');
        if (aligned) scroller.scrollTo({ top: previousScroll, behavior: 'instant' });
        aligned = false;
        return;
      }
      playback.style.setProperty('--media-theater-height', `${scroller.clientHeight}px`);
      if (!aligned) {
        const bounds = scroller.getBoundingClientRect();
        scroller.scrollTo({
          top: scroller.scrollTop + frame.getBoundingClientRect().top - bounds.top,
          behavior: 'instant',
        });
        aligned = true;
      }
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(scroller);

    desktop.addEventListener('change', align);
    return () => {
      observer.disconnect();
      desktop.removeEventListener('change', align);
      playback.style.removeProperty('--media-theater-height');
      if (aligned) scroller.scrollTo({ top: previousScroll, behavior: 'instant' });
      previousScrollRef.current = null;
    };
  }, [isStarted, source?.kind, theater]);

  useLayoutEffect(() => {
    const from = beforeTheater.current;
    beforeTheater.current = null;
    const video = videoFrame.current;
    if (!video || !from?.width || !from.height || document.fullscreenElement) return;
    const motion = window.matchMedia(
      '(min-width: 1024px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
    );
    if (!motion.matches) return;
    const to = video.getBoundingClientRect();
    if (!to.width || !to.height) return;
    // Resize the viewport without stretching the video or moving the content below it.
    const animation = video.animate(
      [from, to].map((rect) => ({
        width: rect.width + 'px',
        height: rect.height + 'px',
        marginBottom: to.height - rect.height + 'px',
        translate: `${rect.left - to.left}px ${rect.top - to.top}px`,
        zIndex: 30,
      })),
      { duration: 240, easing: 'ease-out' },
    );
    return () => animation.cancel();
  }, [theater]);
  const sourceIssue = source ? getMediaSourcePlaybackIssue(source) : null;
  const sourceIssueContent = sourceIssue ? playbackIssueContent[sourceIssue] : null;
  const changeSourceAction = onSelectAnotherSource
    ? { label: 'Выбрать другой источник', onClick: onSelectAnotherSource }
    : undefined;

  const activeSource =
    source &&
    isStarted &&
    !sourceIssue &&
    (source.kind === 'embed' || source.kind === 'hls' || source.kind === 'mp4')
      ? source
      : undefined;
  const activeEmbedSource = activeSource?.kind === 'embed' ? activeSource : undefined;
  const activeVideoSource =
    activeSource?.kind === 'hls' || activeSource?.kind === 'mp4' ? activeSource : undefined;

  return (
    <section
      ref={sectionRef}
      className={[
        embedded ? 'media-player-embedded' : '',
        theater && isStarted && activeVideoSource ? 'media-player-theater' : '',
      ].join(' ')}
      aria-label={`Плеер: ${mediaTitle}`}
    >
      <div
        ref={videoFrame}
        className={[
          'relative isolate aspect-video overflow-hidden bg-black',
          embedded ? 'rounded-b-card' : 'rounded-card border border-border shadow-surface',
        ].join(' ')}
      >
        {!isStarted && backdrop && (
          <MediaBackdropArtwork
            artwork={backdrop}
            className="absolute inset-0 -z-20"
            fetchPriority="high"
            responsive="player"
          />
        )}

        {!isStarted && <div className="absolute inset-0 -z-10 bg-black/55" />}

        {activeEmbedSource && status !== 'error' && (
          <iframe
            referrerPolicy={
              activeEmbedSource.provider === 'aderom-streaming' ? 'no-referrer' : undefined
            }
            src={activeEmbedSource.url}
            title={`Плеер ${activeEmbedSource.label}: ${mediaTitle}`}
            className="absolute inset-0 z-0 size-full border-0"
            sandbox="allow-forms allow-presentation allow-same-origin allow-scripts"
            allow="autoplay; encrypted-media; fullscreen *; picture-in-picture"
            onLoad={onReady}
            onError={onError}
          />
        )}

        {activeVideoSource && status !== 'error' && (
          <MediaVideoRenderer
            source={activeVideoSource}
            mediaTitle={mediaTitle}
            shouldAutoPlay={shouldAutoPlay}
            initialPositionSeconds={initialPositionSeconds}
            directControls={directControls}
            torrentTimeline={torrentTimeline}
            localPlayback={localPlayback}
            preferences={preferences}
            onAdActive={onAdActive}
            onPlayer={onPlayer}
            roomPlayback={roomPlayback}
            navigation={navigation}
            playbackAds={playbackAds}
            onReady={onReady}
            onError={onError}
            onPlay={onPlay}
            onPause={onPause}
            onProgress={onProgress}
          />
        )}

        <div
          className={[
            'relative z-10 flex size-full items-center justify-center p-5 text-center sm:p-8',
            !selection &&
            ((activeSource && status === 'ready') || (activeVideoSource && status === 'loading'))
              ? 'pointer-events-none'
              : '',
          ].join(' ')}
        >
          {selection}
          {!selection && (
            <>
              {!source && !isStarted && emptyState && (
                <ErrorState
                  variant="player"
                  title={emptyState.title}
                  description={emptyState.description}
                  visualCode={emptyState.visualCode}
                  visualLabel={emptyState.visualLabel}
                  className={friendlyStateClassName}
                  tone="accent"
                />
              )}

              {source && sourceIssueContent && !isSelectingSource && (
                <ErrorState
                  variant="player"
                  title={sourceIssueContent.title}
                  description={sourceIssueContent.description}
                  visualCode={sourceIssueContent.visualCode}
                  visualLabel={sourceIssueContent.visualLabel}
                  className={friendlyStateClassName}
                  tone="accent"
                  secondaryAction={changeSourceAction}
                />
              )}

              {source && !isStarted && !sourceIssue && (
                <div className="flex flex-col items-center">
                  <IconButton
                    size="custom"
                    variant="bare"
                    aria-label={isSelectingSource ? 'Смотреть' : `Запустить ${source.label}`}
                    className={[
                      'size-16 rounded-full border border-white/30 bg-black/45 text-white',
                      'backdrop-blur-sm hover:border-watermark/80 hover:bg-watermark/25',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-watermark/60',
                    ].join(' ')}
                    onClick={onStart}
                  >
                    <PlayIcon className="size-7" />
                  </IconButton>

                  <p className="mt-3 font-semibold text-white">
                    {isSelectingSource ? 'Смотреть' : source.label}
                  </p>
                  <p className="mt-1 min-h-lh text-caption text-white/70">
                    {!isSelectingSource && getSourceDescription(source)}
                  </p>
                </div>
              )}

              {isStarted &&
                status === 'loading' &&
                (!source || !sourceIssue) &&
                (loading ?? (
                  <Spinner
                    size="large"
                    label={source ? `Загрузка плеера ${source.label}` : 'Подготовка видео'}
                    className="[&>span:first-child]:text-white [&>span:first-child>span:last-child]:text-white/60"
                  />
                ))}

              {source && isStarted && !sourceIssue && status === 'ready' && !activeSource && (
                <div role="status">
                  <p className="text-heading text-white">{source.label}</p>
                  <p className="mt-2 text-caption text-white/60">
                    Этот тип источника пока не подключён
                  </p>
                </div>
              )}

              {isStarted && (!source || !sourceIssue) && status === 'error' && (
                <ErrorState
                  variant="player"
                  title="Не удалось загрузить плеер"
                  description={errorDescription ?? 'Проверьте подключение и попробуйте ещё раз.'}
                  onRetry={onRetry}
                  secondaryAction={changeSourceAction}
                  retryLabel="Повторить"
                  visualLabel="Плеер недоступен"
                />
              )}
            </>
          )}
        </div>
      </div>
      {roomPlayback && activeVideoSource && status === 'ready' && (
        <RoomReactions
          key={roomPlayback.room.id}
          roomId={roomPlayback.room.id}
          player={roomPlayer ?? null}
          frame={videoFrame}
        />
      )}
    </section>
  );
}
