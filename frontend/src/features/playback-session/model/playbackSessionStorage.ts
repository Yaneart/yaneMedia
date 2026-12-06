import { isLocalPlaybackSourceRef, type PlaybackSession } from '@/entities/playback';
import {
  isRecord,
  isNonEmptyString,
  isNonNegativeFiniteNumber,
  isMediaSnapshot,
  isEpisodeSelection,
} from './playbackStorageValidation';
import { progressSourceRef } from './progressSource';

const PLAYBACK_SESSION_STORAGE_KEY = 'yanemedia-playback-session';
const PLAYBACK_SESSION_STORAGE_VERSION = 2;

export type OwnedPlaybackSession = {
  ownerId: string | null;
  session: PlaybackSession;
};

type StoredPlaybackSession = OwnedPlaybackSession & {
  version: typeof PLAYBACK_SESSION_STORAGE_VERSION;
};

export function getPlaybackSessionForOwner(
  storedSession: OwnedPlaybackSession | null,
  ownerId: string | null | undefined,
): PlaybackSession | null {
  if (ownerId === undefined || !storedSession) return null;

  return storedSession.ownerId === ownerId ||
    (storedSession.ownerId === null &&
      ownerId !== null &&
      !isLocalPlaybackSourceRef(storedSession.session.sourceRef))
    ? storedSession.session
    : null;
}

export function reconcilePlaybackSessionOwner(
  storedSession: OwnedPlaybackSession | null,
  previousOwnerId: string | null | undefined,
  ownerId: string | null,
): OwnedPlaybackSession | null {
  if (!storedSession || storedSession.ownerId === ownerId) return storedSession;

  return storedSession.ownerId === null &&
    !isLocalPlaybackSourceRef(storedSession.session.sourceRef) &&
    ownerId !== null &&
    (previousOwnerId === undefined || previousOwnerId === null)
    ? { ...storedSession, ownerId }
    : null;
}

function isPlaybackState(value: unknown): boolean {
  return value === 'playing' || value === 'paused';
}

function isPlaybackSession(value: unknown): value is PlaybackSession {
  if (!isRecord(value)) {
    return false;
  }

  const hasValidDuration =
    value.durationSeconds === null || isNonNegativeFiniteNumber(value.durationSeconds);

  const hasValidVolume =
    typeof value.volume === 'number' &&
    Number.isFinite(value.volume) &&
    value.volume >= 0 &&
    value.volume <= 1;

  const hasValidUpdatedAt =
    typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt));

  return (
    isNonEmptyString(value.mediaRef) &&
    isMediaSnapshot(value.mediaSnapshot) &&
    isNonEmptyString(value.sourceRef) &&
    (value.playbackKey === undefined || isNonEmptyString(value.playbackKey)) &&
    isEpisodeSelection(value.episode) &&
    isPlaybackState(value.state) &&
    isNonNegativeFiniteNumber(value.positionSeconds) &&
    hasValidDuration &&
    hasValidVolume &&
    hasValidUpdatedAt
  );
}

function isStoredPlaybackSession(value: unknown): value is StoredPlaybackSession {
  return (
    isRecord(value) &&
    value.version === PLAYBACK_SESSION_STORAGE_VERSION &&
    (value.ownerId === null || isNonEmptyString(value.ownerId)) &&
    isPlaybackSession(value.session)
  );
}

export function loadPlaybackSession(): StoredPlaybackSession | null {
  try {
    const serializedSession = window.localStorage.getItem(PLAYBACK_SESSION_STORAGE_KEY);

    if (!serializedSession) {
      return null;
    }

    const storedSession: unknown = JSON.parse(serializedSession);

    if (!isStoredPlaybackSession(storedSession)) {
      return null;
    }

    const { session } = storedSession;
    const positionSeconds =
      session.durationSeconds === null
        ? session.positionSeconds
        : Math.min(session.positionSeconds, session.durationSeconds);

    return {
      ...storedSession,
      session: {
        ...session,
        sourceRef: progressSourceRef(session.sourceRef),
        state: 'paused',
        positionSeconds,
      },
    };
  } catch {
    return null;
  }
}

export function savePlaybackSession(ownerId: string | null, session: PlaybackSession): void {
  try {
    const storedSession: StoredPlaybackSession = {
      version: PLAYBACK_SESSION_STORAGE_VERSION,
      ownerId,
      session: { ...session, sourceRef: progressSourceRef(session.sourceRef) },
    };

    window.localStorage.setItem(PLAYBACK_SESSION_STORAGE_KEY, JSON.stringify(storedSession));
  } catch {
    // Активный просмотр продолжит работать только до обновления страницы.
  }
}

export function removePlaybackSession(): void {
  try {
    window.localStorage.removeItem(PLAYBACK_SESSION_STORAGE_KEY);
  } catch {
    // Активный просмотр уже завершён в памяти приложения.
  }
}
