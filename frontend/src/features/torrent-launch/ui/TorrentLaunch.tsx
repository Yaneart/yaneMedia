import { hasVerifiedAccount } from '@/entities/profile';
import { TorrentCandidatesPanel } from './TorrentCandidatesPanel';
import { TorrentManualForm } from './TorrentManualForm';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react';

import { getAuthAccountKey, useAuth } from '@/entities/auth';
import type { AnimeSeasonChainEntry, MediaDetails } from '@/entities/media';
import type { PlaybackEpisodeSelection } from '@/entities/playback';
import {
  activeTorrentSessionQueryOptions,
  cacheTorrentSession,
  createFileSession,
  createMagnetSession,
  createCandidateSession,
  getTorrentCandidates,
  newTorrentIdempotencyKey,
  preferredTorrentAudio,
  rememberTorrentAudio,
  switchTorrentFile,
  stopTorrentSession,
  torrentAccountSignal,
  torrentSessionQueryOptions,
  torrentSessionQueryKeys,
  TorrentRequestError,
  type TorrentSession,
  type TorrentSessionState,
  type TorrentCandidate,
} from '@/entities/torrent-session';
import { ResendVerification } from '@/features/auth-form';
import { privateProfileQueryOptions } from '@/features/social-data';
import { SocialLoginLink, useRestoreSocialAction } from '@/features/social-access';
import { Feedback, Button } from '@/shared';
import {
  initialTorrentEpisode,
  sameTorrentEpisode,
  torrentEpisodes,
} from '../model/torrentEpisodes';

const maxTorrentFileBytes = 2 * 1024 * 1024;
const maxMagnetBytes = 4096;

function describeCreateError(error: unknown): string {
  if (!(error instanceof TorrentRequestError))
    return 'Не удалось создать сессию. Попробуйте снова.';
  if (error.code === 'TORRENT_ACTIVE_SESSION_EXISTS')
    return 'У вас уже есть активный торрент. Завершите его перед запуском нового.';
  if (error.code === 'TORRENT_CAPACITY_EXCEEDED' || error.code === 'TORRENT_RESOURCE_LIMIT')
    return 'Сервис сейчас занят. Попробуйте позже.';
  if (error.code === 'TORRENT_INVALID_INPUT' || error.code === 'VALIDATION_FAILED')
    return 'Проверьте magnet-ссылку или файл .torrent.';
  if (error.code === 'TORRENT_FILE_TYPE_UNSUPPORTED') return 'Выберите корректный файл .torrent.';
  if (error.status === 413 || error.code === 'PAYLOAD_TOO_LARGE')
    return 'Файл .torrent не должен превышать 2 Мб.';
  if (error.status === 429) return 'Слишком много попыток. Подождите и попробуйте снова.';
  if (error.status === 503 || error.kind === 'network')
    return 'Торрент-сервис временно недоступен. Попробуйте позже.';
  if (error.status === 401) return 'Сессия входа завершилась. Войдите снова.';
  if (error.status === 403) return 'Подтвердите email, чтобы смотреть торрент.';
  return 'Не удалось создать сессию. Попробуйте снова.';
}

function describeFailure(session: TorrentSession): string {
  switch (session.failure?.code) {
    case 'TORRENT_METADATA_TIMEOUT':
      return 'Не удалось получить данные раздачи вовремя. Проверьте доступность участников и попробуйте снова.';
    case 'TORRENT_NO_VIDEO_FILES':
      return 'В раздаче нет подходящих видеофайлов. Выберите другой торрент.';
    case 'TORRENT_SIZE_LIMIT_EXCEEDED':
      return 'Размер раздачи или видео превышает 200 Гб. Выберите другой торрент.';
    case 'TORRENT_UNSUPPORTED_MEDIA':
      return 'Формат видео не поддерживается. Для 1440p и 4K нужен совместимый браузер. Выберите другой файл или торрент.';
    case 'TORRENT_HDR_UNSUPPORTED':
      return 'Ограничение HDR снято. Переоткройте торрент, чтобы повторить проверку формата.';
    case 'TORRENT_PROBE_TIMEOUT':
      return 'Не удалось проверить видео вовремя. Проверьте скорость раздачи и попробуйте снова.';
    case 'TORRENT_PLAYBACK_TIMEOUT':
      return 'Видео слишком долго загружается от участников. Попробуйте позже или выберите другую раздачу.';
    case 'TORRENT_TRANSCODE_FAILED':
      return 'Не удалось преобразовать видео для браузера. Попробуйте другой файл.';
    case 'TORRENT_CAPACITY_EXCEEDED':
    case 'TORRENT_RESOURCE_LIMIT':
      return 'Сервис сейчас занят. Попробуйте позже.';
    case 'TORRENT_UPSTREAM_UNAVAILABLE':
    case 'TORRENT_UNAVAILABLE':
      return 'Торрент-сервис временно недоступен. Попробуйте позже.';
    default:
      return 'Не удалось подготовить торрент. Попробуйте снова или выберите другой.';
  }
}

function describeCommandError(error: unknown, action: string): string {
  if (error instanceof TorrentRequestError) {
    if (error.status === 404)
      return 'Сессия завершилась или срок её действия истёк. Начните заново.';
    if (error.code === 'TORRENT_UNSUPPORTED_MEDIA')
      return 'Видео или браузер не поддерживают выбранный формат. Для старой сессии переоткройте торрент.';
    if (error.code === 'TORRENT_CLIENT_UNSUPPORTED')
      return 'Браузер не подтвердил воспроизведение исходного формата видео. Попробуйте совместимый браузер или другой файл.';
    if (error.code === 'TORRENT_SESSION_CHANGED')
      return 'Состояние торрента изменилось. Обновите данные и повторите действие.';
    if (error.code === 'TORRENT_CAPACITY_EXCEEDED' || error.code === 'TORRENT_RESOURCE_LIMIT')
      return 'Сервис сейчас занят. Попробуйте позже.';
    if (error.status === 503 || error.kind === 'network')
      return 'Торрент-сервис временно недоступен. Попробуйте позже.';
  }
  return `Не удалось ${action}. Попробуйте снова.`;
}

function preparationLabel(session: TorrentSession): string {
  switch (session.state) {
    case 'created':
      return 'Подключаем торрент-сервис…';
    case 'fetching_metadata':
      return 'Получаем данные раздачи…';
    case 'probing':
      return 'Проверяем видеофайл…';
    case 'preparing':
      return 'Готовим видео к просмотру…';
    case 'awaiting_playback':
      return 'Файл готов к следующему этапу просмотра.';
    case 'ready':
      return 'Видео подготовлено к просмотру.';
    default:
      return 'Подготовка торрента';
  }
}

export function TorrentLaunch({
  mediaRef,
  season,
  episode,
  activeSession,
  resumePositionSeconds,
  onPlaybackReady,
  onSessionChange,
  open,
  onOpenChange,
  onSourceSelect,
  playRequest = 0,
  onPlaybackError,
  onPreparationChange,
  selected = false,
  media,
  animeRelease,
  requestedEpisode = null,
  requestedFileRef = null,
  onFileSelectionRequired,
  sourceRevision = 0,
}: {
  sourceRevision?: number;
  media: MediaDetails;
  animeRelease?: Pick<
    AnimeSeasonChainEntry,
    'number' | 'seasonEpisodeOffset' | 'absoluteEpisodeOffset' | 'canonicalMappingVerified'
  >;
  requestedEpisode?: PlaybackEpisodeSelection | null;
  requestedFileRef?: string | null;
  onFileSelectionRequired?: () => void;
  selected?: boolean;
  onSourceSelect?: () => void;
  playRequest?: number;
  onPlaybackError?: (message: string) => void;
  onPreparationChange?: (state: TorrentSessionState) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mediaRef: string;
  season?: number;
  episode?: number;
  activeSession: TorrentSession | null;
  resumePositionSeconds: number;
  onPlaybackReady: (session: TorrentSession, episode?: PlaybackEpisodeSelection | null) => void;
  onSessionChange: (session: TorrentSession | null) => void;
}) {
  const { state: authState, refresh } = useAuth();
  const accountKey =
    authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : 'inactive';
  const queryClient = useQueryClient();
  const panelRef = useRef<HTMLElement>(null);
  const profileQuery = useQuery({
    ...privateProfileQueryOptions(accountKey),
    enabled: open && authState.status === 'authenticated',
  });
  const [inputKind, setInputKind] = useState<'magnet' | 'file'>('magnet');
  const [magnet, setMagnet] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [session, setSession] = useState<TorrentSession | null>(null);
  const [selectedCandidateRef, setSelectedCandidateRef] = useState<string | null>(null);
  const [audioChoice, setAudioChoice] = useState<{
    scope: AbortSignal;
    sessionId: string;
    fileRef: string | null;
    version: number;
    ref: string;
  } | null>(null);
  const [pending, setPending] = useState<false | 'admission' | 'playback'>(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const playbackRequestRef = useRef<AbortController | null>(null);
  const createKeyRef = useRef<string | null>(null);
  const candidateKeyRef = useRef<{ ref: string; key: string } | null>(null);
  const previousPlayRequest = useRef(playRequest);
  const waitingForPlayback = useRef(false);
  const previousAccountRef = useRef(accountKey);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const activeQuery = useQuery({
    ...activeTorrentSessionQueryOptions(accountKey, mediaRef),
    enabled:
      open &&
      authState.status === 'authenticated' &&
      hasVerifiedAccount(profileQuery.data) === true,
  });
  const sessionQuery = useQuery({
    ...torrentSessionQueryOptions(accountKey, session?.id ?? 'inactive'),
    enabled: authState.status === 'authenticated' && !!session,
  });
  const currentSession = session ? (sessionQuery.data ?? session) : null;
  const chosenAudio =
    audioChoice &&
    !audioChoice.scope.aborted &&
    audioChoice.sessionId === currentSession?.id &&
    audioChoice.fileRef === currentSession.selectedFileRef &&
    audioChoice.version === currentSession.version
      ? currentSession.audioTracks.find((track) => track.ref === audioChoice.ref)
      : undefined;
  if (audioChoice && !chosenAudio) setAudioChoice(null);
  const selectedAudio =
    chosenAudio ??
    currentSession?.audioTracks.find(
      (track) => track.ref === currentSession.playback?.selectedAudioTrackRef,
    ) ??
    preferredTorrentAudio(currentSession?.audioTracks ?? []);
  const discoveryQuery = useQuery({
    queryKey: ['account', accountKey, 'torrent-discovery', mediaRef, season, episode],
    queryFn: ({ signal }) => getTorrentCandidates(mediaRef, season, episode, signal),
    enabled:
      open &&
      authState.status === 'authenticated' &&
      hasVerifiedAccount(profileQuery.data) === true,
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!pending && !session && activeSession && activeSession.mediaRef === mediaRef)
      setSession(activeSession);
  }, [activeSession, mediaRef, pending, session]);

  useEffect(() => {
    if (!pending && !session && activeQuery.data?.mediaRef === mediaRef)
      setSession(activeQuery.data);
  }, [activeQuery.data, mediaRef, pending, session]);

  useEffect(() => {
    if (!pending && session && sessionQuery.data?.id === session.id)
      onSessionChange(sessionQuery.data);
  }, [onSessionChange, pending, session, sessionQuery.data]);

  useEffect(() => {
    if (
      pending ||
      !session ||
      !(sessionQuery.error instanceof TorrentRequestError) ||
      sessionQuery.error.status !== 404
    )
      return;
    setSession(null);
    waitingForPlayback.current = false;
    queryClient.setQueryData(torrentSessionQueryKeys.active(accountKey, mediaRef), null);
    onSessionChange(null);
  }, [accountKey, mediaRef, onSessionChange, pending, queryClient, session, sessionQuery.error]);

  useEffect(() => {
    if (!selected) {
      waitingForPlayback.current = false;
      playbackRequestRef.current?.abort();
    }
  }, [selected]);

  useRestoreSocialAction('torrent', () => onOpenChange(true));

  useEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (previousAccountRef.current === accountKey) return;
    previousAccountRef.current = accountKey;
    requestRef.current?.abort();
    setAudioChoice(null);
    setSession(null);
    setSelectedCandidateRef(null);
    onSessionChange(null);
    setError(null);
    setPending(false);
    setMagnet('');
    setFile(null);
    setInputError(null);
    createKeyRef.current = null;
    candidateKeyRef.current = null;
  }, [accountKey, onSessionChange]);

  useEffect(() => {
    const cancel = () => {
      requestRef.current?.abort();
      waitingForPlayback.current = false;
    };
    const hide = () => {
      cancel();
      setSession(null);
      setSelectedCandidateRef(null);
      setPending(false);
      setError(null);
    };
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      cancel();
    };
  }, [accountKey, mediaRef, sourceRevision]);

  const stopPrevious = async (signal: AbortSignal) => {
    let previous = session ?? activeQuery.data ?? activeSession;
    if (!previous && activeQuery.isError) {
      const refreshed = await activeQuery.refetch();
      if (refreshed.error) throw refreshed.error;
      previous = refreshed.data ?? null;
    }
    if (!previous) return;
    await queryClient.cancelQueries({
      queryKey: torrentSessionQueryKeys.session(accountKey, previous.id),
    });
    try {
      await stopTorrentSession(previous.id, signal);
    } catch (cause) {
      if (!(cause instanceof TorrentRequestError) || cause.status !== 404) throw cause;
    }
    signal.throwIfAborted();
    setSession(null);
    setSelectedCandidateRef(null);
    queryClient.setQueryData(torrentSessionQueryKeys.active(accountKey, mediaRef), null);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      pending === 'admission' ||
      authState.status !== 'authenticated' ||
      !hasVerifiedAccount(profileQuery.data)
    )
      return;
    setInputError(null);
    const value = magnet.trim();
    if (
      inputKind === 'magnet' &&
      (!value.startsWith('magnet:?') || new TextEncoder().encode(value).length > maxMagnetBytes)
    ) {
      setInputError('Введите magnet-ссылку длиной до 4096 байт.');
      return;
    }
    if (inputKind === 'file' && (!file || file.size > maxTorrentFileBytes)) {
      setInputError('Выберите файл .torrent размером до 2 Мб.');
      return;
    }

    const controller = new AbortController();
    requestRef.current?.abort();
    const createKey = (createKeyRef.current ??= newTorrentIdempotencyKey());
    requestRef.current = controller;
    setPending('admission');
    setError(null);
    onSourceSelect?.();
    try {
      await stopPrevious(controller.signal);
      const created =
        inputKind === 'magnet'
          ? await createMagnetSession(value, createKey, controller.signal, mediaRef)
          : await createFileSession(file!, createKey, controller.signal, mediaRef);
      if (controller.signal.aborted) return;
      cacheTorrentSession(queryClient, accountKey, created);
      queryClient.setQueryData(torrentSessionQueryKeys.active(accountKey, mediaRef), created);
      setSession(created);
      onSessionChange(created);
      createKeyRef.current = null;
    } catch (cause) {
      if (!controller.signal.aborted) {
        waitingForPlayback.current = false;
        const message = describeCreateError(cause);
        setError(message);
        onPlaybackError?.(message);
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setPending(false);
      }
    }
  };

  const chooseCandidate = async (candidate: TorrentCandidate) => {
    if (
      pending === 'admission' ||
      authState.status !== 'authenticated' ||
      hasVerifiedAccount(profileQuery.data) !== true
    )
      return;
    if (
      selected &&
      selectedCandidateRef === candidate.candidateRef &&
      currentSession?.state !== 'failed'
    )
      return;
    if (!discoveryQuery.data || Date.now() >= discoveryQuery.data.expiresAt) {
      setError('Результаты поиска устарели. Обновите список и выберите раздачу снова.');
      void discoveryQuery.refetch();
      return;
    }
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    const key =
      candidateKeyRef.current?.ref === candidate.candidateRef
        ? candidateKeyRef.current.key
        : newTorrentIdempotencyKey();
    candidateKeyRef.current = { ref: candidate.candidateRef, key };
    setPending('admission');
    setError(null);
    onSourceSelect?.();
    try {
      await stopPrevious(controller.signal);
      const created = await createCandidateSession(candidate.candidateRef, key, controller.signal);
      if (controller.signal.aborted) return;
      cacheTorrentSession(queryClient, accountKey, created);
      queryClient.setQueryData(torrentSessionQueryKeys.active(accountKey, mediaRef), created);
      setSession(created);
      setSelectedCandidateRef(candidate.candidateRef);
      onSessionChange(created);
      candidateKeyRef.current = null;
    } catch (cause) {
      if (!controller.signal.aborted) {
        waitingForPlayback.current = false;
        const message =
          cause instanceof TorrentRequestError && cause.status === 404
            ? 'Раздача больше недоступна. Обновите поиск и выберите другую.'
            : cause instanceof TorrentRequestError && cause.code === 'TORRENT_CANDIDATE_UNSAFE'
              ? 'Файл раздачи не прошёл проверку. Выберите другую раздачу.'
              : describeCreateError(cause);
        setError(message);
        onPlaybackError?.(message);
        if (cause instanceof TorrentRequestError && cause.status === 404)
          void discoveryQuery.refetch();
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setPending(false);
      }
    }
  };

  const play = async () => {
    if (!currentSession || pending || sessionQuery.isError) return;
    const rows = torrentEpisodes(currentSession.files, media, animeRelease);
    const movie = media.type === 'movie' || (media.type === 'anime' && media.animeKind === 'movie');
    const target = requestedFileRef
      ? rows.find((row) => row.file.ref === requestedFileRef)
      : initialTorrentEpisode(rows, requestedEpisode, movie);
    if (!target) {
      onFileSelectionRequired?.();
      return;
    }
    const startPositionSeconds =
      (sameTorrentEpisode(target.episode, requestedEpisode) || (movie && !requestedEpisode)) &&
      Number.isFinite(resumePositionSeconds) &&
      resumePositionSeconds > 0
        ? resumePositionSeconds
        : 0;
    const controller = new AbortController();
    requestRef.current = controller;
    playbackRequestRef.current = controller;
    const scope = torrentAccountSignal();
    setPending('playback');
    setError(null);
    try {
      await queryClient.cancelQueries({
        queryKey: torrentSessionQueryKeys.session(accountKey, currentSession.id),
      });
      controller.signal.throwIfAborted();
      scope.throwIfAborted();
      if (selectedAudio) rememberTorrentAudio(selectedAudio);
      const updated = await switchTorrentFile(
        currentSession,
        target.file.ref,
        startPositionSeconds,
        controller.signal,
        onPreparationChange,
        selectedAudio?.ref,
      );
      if (controller.signal.aborted) return;
      await queryClient.cancelQueries({
        queryKey: torrentSessionQueryKeys.session(accountKey, updated.id),
        exact: true,
      });
      if (controller.signal.aborted) return;
      cacheTorrentSession(queryClient, accountKey, updated);
      setSession(updated);
      onSessionChange(updated);
      if (selectedRef.current) onPlaybackReady(updated, target.episode);
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = describeCommandError(cause, 'подготовить воспроизведение');
        setError(message);
        onPlaybackError?.(message);
        void sessionQuery.refetch();
      }
    } finally {
      if (playbackRequestRef.current === controller) playbackRequestRef.current = null;
      if (requestRef.current === controller) {
        requestRef.current = null;
        setPending(false);
      }
    }
  };

  const requestPlay = useEffectEvent(() => {
    if (!currentSession || pending) return;
    if (sessionQuery.isError) {
      waitingForPlayback.current = false;
      const message = describeCommandError(sessionQuery.error, 'получить состояние торрента');
      setError(message);
      onPlaybackError?.(message);
      return;
    }
    if (currentSession.state === 'failed') {
      waitingForPlayback.current = false;
      onPlaybackError?.(describeFailure(currentSession));
      return;
    }
    if (['awaiting_file', 'awaiting_playback', 'ready'].includes(currentSession.state)) {
      waitingForPlayback.current = false;
      void play();
    }
  });

  useEffect(() => {
    if (playRequest !== previousPlayRequest.current) {
      previousPlayRequest.current = playRequest;
      waitingForPlayback.current = true;
    }
    if (waitingForPlayback.current) requestPlay();
  }, [playRequest, currentSession, pending, sessionQuery.error]);

  if (!open) return null;

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-label="Просмотр торрента"
      className="min-w-0 outline-none"
    >
      {open && (
        <div className="space-y-3">
          {authState.status === 'guest' ? (
            <SocialLoginLink intent="torrent" className="font-semibold text-action hover:underline">
              Войти и вернуться к просмотру
            </SocialLoginLink>
          ) : authState.status === 'error' ? (
            <Feedback
              tone="error"
              actions={
                <Button variant="secondary" size="small" onClick={() => void refresh()}>
                  Повторить
                </Button>
              }
            >
              Не удалось проверить сессию входа.
            </Feedback>
          ) : authState.status === 'authenticated' && profileQuery.isError ? (
            <Feedback
              tone="error"
              actions={
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() => void profileQuery.refetch()}
                >
                  Повторить
                </Button>
              }
            >
              Не удалось проверить доступ.
            </Feedback>
          ) : authState.status === 'authenticated' &&
            hasVerifiedAccount(profileQuery.data) === false ? (
            <div className="space-y-3 text-sm text-text-secondary">
              <p>
                Подтвердите email, чтобы смотреть торрент. После подтверждения обновите страницу.
              </p>
              {profileQuery.data?.email && <ResendVerification email={profileQuery.data.email} />}
            </div>
          ) : authState.status === 'authenticated' && hasVerifiedAccount(profileQuery.data) ? (
            <div className="space-y-4">
              {currentSession?.state === 'awaiting_playback' &&
                currentSession.audioTracks.length > 1 && (
                  <label className="block space-y-2 text-sm font-semibold text-text-primary">
                    <span>Аудиодорожка</span>
                    <select
                      aria-label="Аудиодорожка торрента"
                      value={selectedAudio?.ref ?? ''}
                      disabled={!!pending}
                      onChange={(event) => {
                        const track = currentSession.audioTracks.find(
                          (item) => item.ref === event.target.value,
                        );
                        if (!track) return;
                        rememberTorrentAudio(track);
                        setAudioChoice({
                          scope: torrentAccountSignal(),
                          sessionId: currentSession.id,
                          fileRef: currentSession.selectedFileRef,
                          version: currentSession.version,
                          ref: track.ref,
                        });
                      }}
                      className="block w-full rounded-control border border-border bg-surface px-3 py-2"
                    >
                      {currentSession.audioTracks.map((track) => (
                        <option key={track.ref} value={track.ref}>
                          {[
                            track.label,
                            track.language,
                            track.channels ? `${track.channels} кан.` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

              <TorrentCandidatesPanel
                key={JSON.stringify([accountKey, mediaRef, season, episode])}
                query={discoveryQuery}
                pending={pending === 'admission' || activeQuery.isPending}
                selectedCandidateRef={selected ? selectedCandidateRef : null}
                status={
                  currentSession
                    ? currentSession.state === 'ready'
                      ? 'Сейчас воспроизводится'
                      : preparationLabel(currentSession)
                    : undefined
                }
                onRefresh={() => {
                  setError(null);
                  candidateKeyRef.current = null;
                  void discoveryQuery.refetch();
                }}
                onSelect={(candidate) => void chooseCandidate(candidate)}
              />
              <TorrentManualForm
                inputKind={inputKind}
                magnet={magnet}
                inputError={inputError}
                pending={pending === 'admission'}
                onInputKindChange={(value) => {
                  setInputKind(value);
                  setError(null);
                  setInputError(null);
                  createKeyRef.current = null;
                }}
                onMagnetChange={(value) => {
                  setMagnet(value);
                  setError(null);
                  setInputError(null);
                  createKeyRef.current = null;
                }}
                onFileChange={(value) => {
                  setFile(value);
                  setError(null);
                  setInputError(null);
                  createKeyRef.current = null;
                }}
                onSubmit={(event) => void submit(event)}
              />
            </div>
          ) : (
            <p className="text-sm text-text-secondary">Проверяем доступ…</p>
          )}
          {error && <Feedback tone="error">{error}</Feedback>}
        </div>
      )}
    </section>
  );
}
