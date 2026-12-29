import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  useGuestMigration,
  getAuthAccountKey,
  clearAccountQueries,
  useAuth,
} from '@/entities/auth';
import type { CanonicalMediaRef, MediaLocator } from '@/entities/media';
import {
  isTorrentPlaybackSourceRef,
  registerTorrentPlayerStop,
  resetTorrentClientScope,
  stopTorrentSession,
} from '@/entities/torrent-session';
import {
  isLocalPlaybackSourceRef,
  type ContinueWatchingEntry,
  type ContinueWatchingProgressEntry,
  type PlaybackMediaSnapshot,
  type PlaybackSession,
} from '@/entities/playback';
import { ApiClientError } from '@/shared/api';
import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';

import {
  deleteAccountContinueWatching,
  getAccountContinueWatching,
  saveAccountContinueWatching,
  type AccountContinueWatching,
} from '../api/continueWatchingApi';
import {
  accountContinueWatchingQueryKey,
  applyProgressEntry,
  isPlaybackCompleted,
  mergeAccountAndGuestProgress,
  removeProgressEntry,
  toProgressEntry,
  upsertProgressEntry,
} from './accountContinueWatching';
import {
  canonicalizeContinueWatchingEntries,
  loadContinueWatchingEntries,
  normalizeEntries,
  saveContinueWatchingEntries,
} from './continueWatchingStorage';
import { PlaybackSessionContext, type StartPlaybackSessionInput } from './playbackSessionContext';
import {
  getPlaybackSessionForOwner,
  loadPlaybackSession,
  reconcilePlaybackSessionOwner,
  removePlaybackSession,
  savePlaybackSession,
  type OwnedPlaybackSession,
} from './playbackSessionStorage';

type PlaybackSessionProviderProps = {
  children: ReactNode;
};

type AccountMutation =
  | {
      userId: string;
      type: 'save';
      origin: 'playback' | 'migration';
      retry?: boolean;
      entry: ContinueWatchingProgressEntry;
      rollback?: AccountContinueWatching;
    }
  | {
      userId: string;
      type: 'remove';
      mediaRef: string;
      rollback?: AccountContinueWatching;
    };

type NewAccountMutation =
  | Omit<Extract<AccountMutation, { type: 'save' }>, 'rollback'>
  | Omit<Extract<AccountMutation, { type: 'remove' }>, 'rollback'>;

const PROGRESS_WRITE_THROTTLE_MS = 15_000;

function getUpdatedAt() {
  return new Date().toISOString();
}

function normalizeSeconds(seconds: number) {
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

function normalizeDuration(durationSeconds: number | null) {
  return durationSeconds === null || !Number.isFinite(durationSeconds)
    ? null
    : Math.max(0, durationSeconds);
}

function normalizeVolume(volume: number) {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}

function normalizePosition(positionSeconds: number, durationSeconds: number | null) {
  const normalizedPosition = normalizeSeconds(positionSeconds);

  return durationSeconds === null
    ? normalizedPosition
    : Math.min(normalizedPosition, durationSeconds);
}

function toGuestEntry(session: PlaybackSession): ContinueWatchingEntry {
  return { ...toProgressEntry(session), mediaSnapshot: session.mediaSnapshot };
}

function matchesSession(current: PlaybackSession | null, expected?: PlaybackSession) {
  return (
    current &&
    (!expected ||
      (current.mediaRef === expected.mediaRef &&
        current.playbackKey === expected.playbackKey &&
        current.sourceRef === expected.sourceRef &&
        current.episode?.seasonNumber === expected.episode?.seasonNumber &&
        current.episode?.episodeNumber === expected.episode?.episodeNumber &&
        current.episode?.absoluteEpisodeNumber === expected.episode?.absoluteEpisodeNumber))
  );
}

function applyMutation(
  current: AccountContinueWatching,
  mutation: AccountMutation,
): AccountContinueWatching {
  return mutation.type === 'save'
    ? applyProgressEntry(current, mutation.entry)
    : removeProgressEntry(current, mutation.mediaRef);
}

async function executeAccountMutation(mutation: AccountMutation, checkOwner: () => void) {
  checkOwner();
  if (mutation.type === 'remove') {
    return deleteAccountContinueWatching(mutation.mediaRef);
  }

  const { entry } = mutation;
  if (mutation.origin === 'migration' && mutation.retry) {
    const current = await getAccountContinueWatching();
    checkOwner();
    if (current.entries.some((item) => item.mediaRef === entry.mediaRef)) return current;
  }
  return saveAccountContinueWatching(entry.mediaRef, {
    sourceRef: entry.sourceRef,
    episode: entry.episode,
    positionSeconds: entry.positionSeconds,
    durationSeconds: entry.durationSeconds,
  });
}

export function PlaybackSessionProvider({ children }: PlaybackSessionProviderProps) {
  const { state: authState, setGuest, refresh: refreshAuth } = useAuth();
  const queryClient = useQueryClient();
  const [storedSession, setStoredSession] = useState<OwnedPlaybackSession | null>(
    loadPlaybackSession,
  );
  const accountUserId =
    authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : null;
  const [guestEntries, setGuestEntries] = useGuestMigration(
    accountUserId,
    loadContinueWatchingEntries,
    saveContinueWatchingEntries,
    [],
    (guest, pending) => ({
      guest: guest.filter((entry) => isLocalPlaybackSourceRef(entry.sourceRef)),
      pending: normalizeEntries([
        ...guest.filter((entry) => !isLocalPlaybackSourceRef(entry.sourceRef)),
        ...pending,
      ]),
    }),
  );
  const resolvedOwnerId =
    authState.status === 'authenticated'
      ? getAuthAccountKey(authState.user)
      : authState.status === 'guest'
        ? null
        : undefined;
  const session = getPlaybackSessionForOwner(storedSession, resolvedOwnerId);
  const sessionRef = useRef(session);
  const sessionOwnerIdRef = useRef<string | null | undefined>(
    session ? storedSession?.ownerId : undefined,
  );
  const currentUserIdRef = useRef(accountUserId);
  const renderedUserIdRef = useRef(accountUserId);
  const resolvedOwnerIdRef = useRef(resolvedOwnerId);
  const mutationActiveRef = useRef(false);
  const progressWaitersRef = useRef(new Set<() => void>());
  const mutationPausedRef = useRef(false);
  const mutationQueueRef = useRef<AccountMutation[]>([]);
  const failedMutationRef = useRef<AccountMutation | null>(null);
  const trailingProgressRef = useRef<ContinueWatchingProgressEntry | null>(null);
  const progressWaitingForQueryRef = useRef(false);
  const throttleTimerRef = useRef<number | null>(null);
  const lastWriteStartedAtRef = useRef(0);
  const runNextMutationRef = useRef<() => void>(() => undefined);
  const migrationQueuedRefsRef = useRef(new Set<string>());
  const confirmedAccountMediaRefsRef = useRef(new Map<string, Set<string>>());

  sessionRef.current = session;
  sessionOwnerIdRef.current = session ? storedSession?.ownerId : undefined;
  currentUserIdRef.current = accountUserId;

  function confirmProgress(userId: string, result: AccountContinueWatching) {
    const confirmed = new Set(result.entries.map(({ mediaRef }) => mediaRef));
    confirmedAccountMediaRefsRef.current.set(userId, confirmed);
    // Another device may have saved a later item while this queue was paused.
    mutationQueueRef.current = mutationQueueRef.current.filter((queued) => {
      if (
        queued.userId !== userId ||
        queued.type !== 'save' ||
        queued.origin !== 'migration' ||
        !confirmed.has(queued.entry.mediaRef)
      )
        return true;
      migrationQueuedRefsRef.current.delete(`${userId}:${queued.entry.mediaRef}`);
      return false;
    });
  }

  const accountQuery = useQuery({
    queryKey: accountContinueWatchingQueryKey(accountUserId ?? 'inactive'),
    queryFn: async ({ signal }) => {
      const result = await getAccountContinueWatching(signal);

      if (accountUserId && !signal.aborted) confirmProgress(accountUserId, result);

      return result;
    },
    enabled: accountUserId !== null,
    staleTime: 30_000,
  });

  const applyOutstandingMutations = useCallback(
    (base: AccountContinueWatching): AccountContinueWatching => {
      let result = base;

      for (const queued of mutationQueueRef.current) {
        if (queued.userId === currentUserIdRef.current) result = applyMutation(result, queued);
      }

      const trailing = trailingProgressRef.current;
      return trailing ? applyProgressEntry(result, trailing) : result;
    },
    [],
  );

  const mutation = useMutation<AccountContinueWatching, Error, AccountMutation>({
    mutationFn: (variables) =>
      executeAccountMutation(variables, () => {
        if (currentUserIdRef.current !== variables.userId)
          throw new DOMException('Account changed', 'AbortError');
      }),
    onSuccess: (result, variables) => {
      if (currentUserIdRef.current !== variables.userId) return;

      failedMutationRef.current = null;
      confirmProgress(variables.userId, result);
      queryClient.setQueryData(
        accountContinueWatchingQueryKey(variables.userId),
        applyOutstandingMutations(result),
      );

      if (variables.type === 'save' && variables.origin === 'migration') {
        migrationQueuedRefsRef.current.delete(`${variables.userId}:${variables.entry.mediaRef}`);
        setGuestEntries((current) =>
          current.filter(({ mediaRef }) => mediaRef !== variables.entry.mediaRef),
        );
      }
    },
    onError: (error, variables) => {
      if (currentUserIdRef.current !== variables.userId) return;

      if (error instanceof ApiClientError && error.status === 401) {
        mutationPausedRef.current = true;
        setGuest();
        return;
      }

      failedMutationRef.current = variables;
      mutationPausedRef.current = true;
      queryClient.setQueryData(
        accountContinueWatchingQueryKey(variables.userId),
        applyOutstandingMutations(variables.rollback ?? { entries: [] }),
      );
    },
    onSettled: (_result, error, variables) => {
      mutationActiveRef.current = false;
      if (!error || currentUserIdRef.current !== variables.userId) runNextMutationRef.current();
      for (const notify of progressWaitersRef.current) notify();
    },
  });
  const { isError: isMutationError, mutate, reset } = mutation;

  const runAccountMutation = useCallback(
    (next: NewAccountMutation) => {
      if (currentUserIdRef.current !== next.userId) return;

      const queryKey = accountContinueWatchingQueryKey(next.userId);
      const previous = queryClient.getQueryData<AccountContinueWatching>(queryKey) ?? {
        entries: [],
      };
      const mutationWithRollback = { ...next, rollback: previous } as AccountMutation;

      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, applyMutation(previous, mutationWithRollback));

      const queuedIndex =
        next.type === 'save'
          ? mutationQueueRef.current.findIndex(
              (queued) =>
                queued.type === 'save' &&
                queued.userId === next.userId &&
                queued.entry.mediaRef === next.entry.mediaRef &&
                queued.origin === next.origin,
            )
          : -1;

      if (queuedIndex >= 0) {
        mutationQueueRef.current[queuedIndex] = {
          ...mutationWithRollback,
          rollback: mutationQueueRef.current[queuedIndex].rollback,
        };
      } else {
        mutationQueueRef.current.push(mutationWithRollback);
      }

      runNextMutationRef.current();
    },
    [queryClient],
  );

  runNextMutationRef.current = () => {
    if (mutationActiveRef.current || mutationPausedRef.current) return;

    let next = mutationQueueRef.current.shift();
    while (next && next.userId !== currentUserIdRef.current) {
      next = mutationQueueRef.current.shift();
    }
    if (!next) return;

    mutationActiveRef.current = true;
    lastWriteStartedAtRef.current = Date.now();
    reset();
    mutate(next);
  };

  const clearThrottleTimer = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
  }, []);

  const enqueueTrailingProgress = useCallback(() => {
    const entry = trailingProgressRef.current;
    const userId = currentUserIdRef.current;
    trailingProgressRef.current = null;
    progressWaitingForQueryRef.current = false;
    throttleTimerRef.current = null;

    if (entry && userId) {
      runAccountMutation({ userId, type: 'save', origin: 'playback', entry });
    }
  }, [runAccountMutation]);

  const syncAccountProgress = useCallback(
    (entry: ContinueWatchingProgressEntry, immediate: boolean) => {
      const userId = currentUserIdRef.current;
      if (!userId) return;

      const queryKey = accountContinueWatchingQueryKey(userId);
      const current = queryClient.getQueryData<AccountContinueWatching>(queryKey);
      if (!current) {
        trailingProgressRef.current = entry;
        progressWaitingForQueryRef.current = true;
        return;
      }

      if (immediate) {
        clearThrottleTimer();
        trailingProgressRef.current = null;
        progressWaitingForQueryRef.current = false;
        runAccountMutation({ userId, type: 'save', origin: 'playback', entry });
        return;
      }

      queryClient.setQueryData(queryKey, applyProgressEntry(current, entry));
      trailingProgressRef.current = entry;
      const remaining = Math.max(
        0,
        PROGRESS_WRITE_THROTTLE_MS - (Date.now() - lastWriteStartedAtRef.current),
      );

      if (remaining === 0) {
        clearThrottleTimer();
        enqueueTrailingProgress();
      } else if (throttleTimerRef.current === null) {
        throttleTimerRef.current = window.setTimeout(enqueueTrailingProgress, remaining);
      }
    },
    [clearThrottleTimer, enqueueTrailingProgress, queryClient, runAccountMutation],
  );

  const removeAccountProgress = useCallback(
    (mediaRef: string) => {
      const userId = currentUserIdRef.current;
      if (!userId) return;

      if (trailingProgressRef.current?.mediaRef === mediaRef) {
        trailingProgressRef.current = null;
        progressWaitingForQueryRef.current = false;
        clearThrottleTimer();
      }
      mutationQueueRef.current = mutationQueueRef.current.filter(
        (queued) =>
          !(
            queued.userId === userId &&
            queued.type === 'save' &&
            queued.entry.mediaRef === mediaRef
          ),
      );
      runAccountMutation({ userId, type: 'remove', mediaRef });
    },
    [clearThrottleTimer, runAccountMutation],
  );

  const updateGuestProgress = useCallback(
    (nextSession: PlaybackSession) => {
      setGuestEntries((entries) => {
        const progress = upsertProgressEntry(entries, toGuestEntry(nextSession));
        const snapshots = new Map(entries.map((entry) => [entry.mediaRef, entry.mediaSnapshot]));
        snapshots.set(nextSession.mediaRef, nextSession.mediaSnapshot);

        return progress.map((entry) => ({
          ...entry,
          mediaSnapshot: snapshots.get(entry.mediaRef)!,
        }));
      });
    },
    [setGuestEntries],
  );

  const recordSession = useCallback(
    (nextSession: PlaybackSession, immediate: boolean) => {
      if (authState.status === 'guest') {
        updateGuestProgress(nextSession);
      } else if (authState.status === 'authenticated') {
        syncAccountProgress(toProgressEntry(nextSession), immediate);
      }
    },
    [authState.status, syncAccountProgress, updateGuestProgress],
  );

  const storeSession = useCallback(
    (nextSession: PlaybackSession | null, ownerId?: string | null) => {
      const nextOwnerId = ownerId === undefined ? sessionOwnerIdRef.current : ownerId;

      if (nextSession && nextOwnerId === undefined) return;

      const nextStoredSession = nextSession
        ? {
            ownerId: nextOwnerId!,
            session: nextSession,
          }
        : null;

      sessionOwnerIdRef.current = nextStoredSession?.ownerId;
      sessionRef.current = nextSession;
      if (nextStoredSession)
        savePlaybackSession(nextStoredSession.ownerId, nextStoredSession.session);
      else removePlaybackSession();
      setStoredSession(nextStoredSession);
    },
    [],
  );

  useEffect(
    () =>
      registerTorrentPlayerStop(() => {
        const current = sessionRef.current;
        if (current && isLocalPlaybackSourceRef(current.sourceRef)) {
          storeSession({ ...current, state: 'paused' });
        }
        if (sessionRef.current && isTorrentPlaybackSourceRef(sessionRef.current.sourceRef)) {
          removePlaybackSession();
          storeSession(null);
        }
      }),
    [storeSession],
  );

  useEffect(() => {
    if (resolvedOwnerId === undefined) return;

    const previousOwnerId = resolvedOwnerIdRef.current;
    resolvedOwnerIdRef.current = resolvedOwnerId;

    setStoredSession((current) =>
      reconcilePlaybackSessionOwner(current, previousOwnerId, resolvedOwnerId),
    );
  }, [resolvedOwnerId]);

  useEffect(() => {
    if (storedSession) savePlaybackSession(storedSession.ownerId, storedSession.session);
    else removePlaybackSession();
  }, [storedSession]);

  useEffect(() => {
    const previousUserId = renderedUserIdRef.current;
    if (previousUserId && previousUserId !== accountUserId) {
      clearAccountQueries(queryClient, previousUserId);
      confirmedAccountMediaRefsRef.current.delete(previousUserId);
    }

    if (previousUserId !== accountUserId) {
      clearThrottleTimer();
      trailingProgressRef.current = null;
      progressWaitingForQueryRef.current = false;
      mutationQueueRef.current = mutationQueueRef.current.filter(
        (queued) => queued.userId === accountUserId,
      );
      mutationPausedRef.current = false;
      failedMutationRef.current = null;
      migrationQueuedRefsRef.current.clear();
      reset();
    }

    renderedUserIdRef.current = accountUserId;
  }, [accountUserId, clearThrottleTimer, queryClient, reset]);

  useEffect(() => clearThrottleTimer, [clearThrottleTimer]);

  useEffect(() => {
    if (!accountUserId || !accountQuery.data) return;

    if (trailingProgressRef.current && progressWaitingForQueryRef.current) {
      const pending = trailingProgressRef.current;
      trailingProgressRef.current = null;
      progressWaitingForQueryRef.current = false;
      syncAccountProgress(pending, true);
    }

    if (guestEntries.length === 0) return;

    const merged = mergeAccountAndGuestProgress(accountQuery.data.entries, guestEntries);
    const accountMediaRefs = new Set(accountQuery.data.entries.map(({ mediaRef }) => mediaRef));
    const guestToMigrate = merged.filter((entry) => !accountMediaRefs.has(entry.mediaRef));
    const confirmedAccountMediaRefs = confirmedAccountMediaRefsRef.current.get(accountUserId);

    setGuestEntries((current) => {
      if (!confirmedAccountMediaRefs) return current;
      const remaining = current.filter(
        ({ mediaRef, sourceRef }) =>
          isLocalPlaybackSourceRef(sourceRef) || !confirmedAccountMediaRefs.has(mediaRef),
      );
      return remaining.length === current.length ? current : remaining;
    });

    for (const entry of [...guestToMigrate].reverse()) {
      const migrationKey = `${accountUserId}:${entry.mediaRef}`;
      if (migrationQueuedRefsRef.current.has(migrationKey)) continue;

      migrationQueuedRefsRef.current.add(migrationKey);
      runAccountMutation({
        userId: accountUserId,
        type: 'save',
        origin: 'migration',
        entry,
      });
    }
  }, [
    setGuestEntries,
    accountQuery.data,
    accountUserId,
    guestEntries,
    runAccountMutation,
    syncAccountProgress,
  ]);

  useEffect(() => {
    if (
      accountUserId &&
      accountQuery.error instanceof ApiClientError &&
      accountQuery.error.status === 401
    ) {
      setGuest();
    }
  }, [accountQuery.error, accountUserId, setGuest]);

  const accountEntries = useMemo(
    () => mergeAccountAndGuestProgress(accountQuery.data?.entries ?? [], guestEntries),
    [accountQuery.data, guestEntries],
  );
  const storedEntries = authState.status === 'authenticated' ? accountEntries : guestEntries;
  const continueWatchingEntries = useMemo(() => {
    if (!session || authState.status === 'loading' || authState.status === 'error') {
      return storedEntries;
    }

    return upsertProgressEntry(storedEntries, toProgressEntry(session));
  }, [authState.status, session, storedEntries]);
  const storageMode =
    authState.status === 'guest'
      ? 'guest'
      : authState.status === 'authenticated'
        ? 'account'
        : 'unavailable';
  const status =
    authState.status === 'loading'
      ? 'loading'
      : authState.status === 'error'
        ? 'error'
        : authState.status === 'guest' || accountQuery.data
          ? 'ready'
          : accountQuery.isError
            ? 'error'
            : 'loading';
  const canManageContinueWatching =
    status === 'ready' &&
    (storageMode === 'guest' || (storageMode === 'account' && accountQuery.data !== undefined));
  const hasSyncError =
    storageMode === 'account' &&
    status === 'ready' &&
    ((accountQuery.isError && accountQuery.data !== undefined) || isMutationError);

  const startSession = useCallback(
    (input: StartPlaybackSessionInput) => {
      if (resolvedOwnerId === undefined) return;
      if (!SERVER_TORRENT_ENABLED && isTorrentPlaybackSourceRef(input.sourceRef)) return;
      const previous = sessionRef.current;
      if (
        previous &&
        isLocalPlaybackSourceRef(previous.sourceRef) &&
        previous.sourceRef !== input.sourceRef
      )
        resetTorrentClientScope();
      if (
        previous &&
        previous.sourceRef !== input.sourceRef &&
        isTorrentPlaybackSourceRef(previous.sourceRef)
      )
        void stopTorrentSession(
          previous.sourceRef.slice('torrent:'.length),
          new AbortController().signal,
        ).catch(() => undefined);

      const durationSeconds = normalizeDuration(input.durationSeconds ?? null);
      const nextSession: PlaybackSession = {
        playbackKey: crypto.randomUUID(),
        mediaRef: input.mediaRef,
        mediaSnapshot: input.mediaSnapshot,
        sourceRef: input.sourceRef,
        episode: input.episode,
        state: 'playing',
        positionSeconds: normalizePosition(input.positionSeconds ?? 0, durationSeconds),
        durationSeconds,
        volume: 1,
        updatedAt: getUpdatedAt(),
      };

      storeSession(nextSession, resolvedOwnerId);
      // Torrent admission/ready is not decoded viewing progress. The renderer
      // records the first confirmed metadata/position event after attachment.
      if (!isTorrentPlaybackSourceRef(input.sourceRef)) recordSession(nextSession, true);
    },
    [recordSession, resolvedOwnerId, storeSession],
  );

  const restoreSession = useCallback(
    (mediaRef: string, mediaSnapshot: PlaybackMediaSnapshot) => {
      if (resolvedOwnerId === undefined) return;

      const entry = continueWatchingEntries.find((candidate) => candidate.mediaRef === mediaRef);
      if (!entry) return;
      if (!SERVER_TORRENT_ENABLED && isTorrentPlaybackSourceRef(entry.sourceRef)) return;

      const previous = sessionRef.current;
      if (
        previous &&
        isLocalPlaybackSourceRef(previous.sourceRef) &&
        previous.sourceRef !== entry.sourceRef
      )
        resetTorrentClientScope();
      if (
        previous &&
        previous.sourceRef !== entry.sourceRef &&
        isTorrentPlaybackSourceRef(previous.sourceRef)
      )
        void stopTorrentSession(
          previous.sourceRef.slice('torrent:'.length),
          new AbortController().signal,
        ).catch(() => undefined);

      const nextSession: PlaybackSession = {
        ...entry,
        mediaSnapshot,
        state: isLocalPlaybackSourceRef(entry.sourceRef) ? 'paused' : 'playing',
        volume: sessionRef.current?.volume ?? 1,
        updatedAt: getUpdatedAt(),
      };
      storeSession(nextSession, resolvedOwnerId);
      recordSession(nextSession, true);
    },
    [continueWatchingEntries, recordSession, resolvedOwnerId, storeSession],
  );

  const removeContinueWatchingEntry = useCallback(
    (mediaRef: string) => {
      if (!canManageContinueWatching) return;

      if (storageMode === 'guest') {
        setGuestEntries((entries) => entries.filter((entry) => entry.mediaRef !== mediaRef));
      } else {
        removeAccountProgress(mediaRef);
      }

      if (sessionRef.current?.mediaRef === mediaRef) {
        const current = sessionRef.current;
        storeSession(null);
        if (isLocalPlaybackSourceRef(current.sourceRef)) resetTorrentClientScope();
        if (isTorrentPlaybackSourceRef(current.sourceRef))
          void stopTorrentSession(
            current.sourceRef.slice('torrent:'.length),
            new AbortController().signal,
          ).catch(() => undefined);
      }
    },
    [setGuestEntries, canManageContinueWatching, removeAccountProgress, storageMode, storeSession],
  );

  const canonicalizeContinueWatching = useCallback(
    (canonicalMediaRefs: ReadonlyMap<MediaLocator, CanonicalMediaRef>) => {
      setGuestEntries((current) =>
        canonicalizeContinueWatchingEntries(current, canonicalMediaRefs),
      );
      const current = sessionRef.current;
      if (!current) return;
      const mediaRef = canonicalMediaRefs.get(current.mediaRef);
      if (mediaRef && mediaRef !== current.mediaRef) storeSession({ ...current, mediaRef });
    },
    [setGuestEntries, storeSession],
  );

  const pauseSession = useCallback(
    (expected?: PlaybackSession) => {
      if (sessionOwnerIdRef.current !== resolvedOwnerId) return;

      const current = sessionRef.current;
      if (!matchesSession(current, expected) || !current || current.state === 'paused') return;

      const next = { ...current, state: 'paused' as const, updatedAt: getUpdatedAt() };
      storeSession(next);
      if (isLocalPlaybackSourceRef(current.sourceRef)) recordSession(next, true);
    },
    [recordSession, resolvedOwnerId, storeSession],
  );

  const resumeSession = useCallback(
    (expected?: PlaybackSession) => {
      if (sessionOwnerIdRef.current !== resolvedOwnerId) return;

      const current = sessionRef.current;
      if (!matchesSession(current, expected) || !current || current.state === 'playing') return;

      const nextSession = { ...current, state: 'playing' as const, updatedAt: getUpdatedAt() };
      storeSession(nextSession);
      recordSession(nextSession, true);
    },
    [recordSession, resolvedOwnerId, storeSession],
  );

  const updateProgress = useCallback(
    (
      positionSeconds: number,
      durationSeconds?: number | null,
      reason: 'periodic' | 'metadata' | 'seek' | 'pause' | 'ended' = 'periodic',
      expected?: PlaybackSession,
    ) => {
      if (sessionOwnerIdRef.current !== resolvedOwnerId) return;

      const current = sessionRef.current;
      if (!current || !matchesSession(current, expected)) return;

      const nextDurationSeconds =
        durationSeconds === undefined
          ? current.durationSeconds
          : normalizeDuration(durationSeconds);
      const nextPositionSeconds = normalizePosition(positionSeconds, nextDurationSeconds);

      if (
        nextPositionSeconds === current.positionSeconds &&
        nextDurationSeconds === current.durationSeconds &&
        reason === 'periodic'
      ) {
        return;
      }

      const nextSession = {
        ...current,
        positionSeconds: nextPositionSeconds,
        durationSeconds: nextDurationSeconds,
        updatedAt: getUpdatedAt(),
      };
      storeSession(nextSession);

      if (isPlaybackCompleted(nextSession)) {
        if (authState.status === 'guest') {
          setGuestEntries((entries) =>
            entries.filter(({ mediaRef }) => mediaRef !== nextSession.mediaRef),
          );
        } else if (authState.status === 'authenticated') {
          removeAccountProgress(nextSession.mediaRef);
        }
        return;
      }

      recordSession(nextSession, reason === 'seek' || reason === 'pause' || reason === 'ended');
    },
    [
      setGuestEntries,
      authState.status,
      recordSession,
      removeAccountProgress,
      resolvedOwnerId,
      storeSession,
    ],
  );

  const setVolume = useCallback(
    (volume: number) => {
      if (sessionOwnerIdRef.current !== resolvedOwnerId) return;

      const current = sessionRef.current;
      if (!current) return;

      const nextVolume = normalizeVolume(volume);
      if (nextVolume === current.volume) return;

      storeSession({ ...current, volume: nextVolume, updatedAt: getUpdatedAt() });
    },
    [resolvedOwnerId, storeSession],
  );

  const endSession = useCallback(
    (expected?: PlaybackSession) => {
      const current = sessionRef.current;
      if (expected && !matchesSession(current, expected)) return;
      if (current && !isPlaybackCompleted(current)) recordSession(current, true);
      storeSession(null);
      if (current && isLocalPlaybackSourceRef(current.sourceRef)) resetTorrentClientScope();
      if (current && isTorrentPlaybackSourceRef(current.sourceRef))
        void stopTorrentSession(
          current.sourceRef.slice('torrent:'.length),
          new AbortController().signal,
        ).catch(() => undefined);
    },
    [recordSession, storeSession],
  );

  const retry = useCallback(() => {
    if (authState.status === 'error') {
      void refreshAuth();
      return;
    }

    const failed = failedMutationRef.current;
    if (failed && failed.userId === accountUserId) {
      failedMutationRef.current = null;
      mutationPausedRef.current = false;
      const queryKey = accountContinueWatchingQueryKey(failed.userId);
      const previous = queryClient.getQueryData<AccountContinueWatching>(queryKey) ?? {
        entries: [],
      };
      const retried = { ...failed, retry: true, rollback: previous };
      queryClient.setQueryData(queryKey, applyMutation(previous, retried));
      mutationQueueRef.current.unshift(retried);
      runNextMutationRef.current();
      return;
    }

    if (accountUserId) void accountQuery.refetch();
  }, [accountQuery, accountUserId, authState.status, queryClient, refreshAuth]);

  const prepareForLogout = useCallback(async () => {
    const current = sessionRef.current;
    if (current && isLocalPlaybackSourceRef(current.sourceRef)) {
      recordSession(current, true);
      resetTorrentClientScope();
    } else if (trailingProgressRef.current) {
      syncAccountProgress(trailingProgressRef.current, true);
    }
    const userId = currentUserIdRef.current;
    if (!userId) return;
    // Keep the account cookie until its queued confirmed progress has settled.
    // An unavailable history service must not prevent logout indefinitely.
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        progressWaitersRef.current.delete(check);
        resolve();
      };
      const check = () => {
        if (
          currentUserIdRef.current !== userId ||
          mutationPausedRef.current ||
          (!mutationActiveRef.current &&
            mutationQueueRef.current.length === 0 &&
            !progressWaitingForQueryRef.current)
        )
          finish();
      };
      const timer = setTimeout(finish, 5_000);
      progressWaitersRef.current.add(check);
      check();
    });
  }, [recordSession, syncAccountProgress]);

  return (
    <PlaybackSessionContext
      value={{
        session,
        continueWatchingEntries,
        status,
        storageMode,
        canManageContinueWatching,
        hasSyncError,
        startSession,
        restoreSession,
        removeContinueWatchingEntry,
        canonicalizeContinueWatching,
        pauseSession,
        resumeSession,
        updateProgress,
        setVolume,
        endSession,
        prepareForLogout,
        retry,
      }}
    >
      {children}
    </PlaybackSessionContext>
  );
}
