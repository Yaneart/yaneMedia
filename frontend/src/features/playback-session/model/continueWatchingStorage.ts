import { migrationStorageKey } from '@/entities/auth';
import type { ContinueWatchingEntry } from '@/entities/playback';
import { isMediaRef, type CanonicalMediaRef, type MediaLocator } from '@/entities/media';
import {
  isRecord,
  isNonEmptyString,
  isNonNegativeFiniteNumber,
  isMediaSnapshot,
  isEpisodeSelection,
} from './playbackStorageValidation';
import { progressSourceRef } from './progressSource';

const CONTINUE_WATCHING_STORAGE_KEY = 'yanemedia-continue-watching';
const CONTINUE_WATCHING_STORAGE_VERSION = 2;
const LEGACY_CONTINUE_WATCHING_STORAGE_VERSION = 1;
export const CONTINUE_WATCHING_ENTRY_LIMIT = 5;

type StoredContinueWatching = {
  version:
    typeof CONTINUE_WATCHING_STORAGE_VERSION | typeof LEGACY_CONTINUE_WATCHING_STORAGE_VERSION;
  entries: ContinueWatchingEntry[];
};

function isContinueWatchingEntry(value: unknown): value is ContinueWatchingEntry {
  if (!isRecord(value)) {
    return false;
  }

  const hasValidDuration =
    value.durationSeconds === null || isNonNegativeFiniteNumber(value.durationSeconds);
  const hasValidUpdatedAt =
    typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt));

  return (
    isMediaRef(value.mediaRef) &&
    isMediaSnapshot(value.mediaSnapshot) &&
    isNonEmptyString(value.sourceRef) &&
    isEpisodeSelection(value.episode) &&
    isNonNegativeFiniteNumber(value.positionSeconds) &&
    hasValidDuration &&
    hasValidUpdatedAt
  );
}

function isStoredContinueWatching(value: unknown): value is StoredContinueWatching {
  return (
    isRecord(value) &&
    (value.version === CONTINUE_WATCHING_STORAGE_VERSION ||
      value.version === LEGACY_CONTINUE_WATCHING_STORAGE_VERSION) &&
    Array.isArray(value.entries) &&
    value.entries.every(isContinueWatchingEntry)
  );
}

export function canonicalizeContinueWatchingEntries(
  entries: readonly ContinueWatchingEntry[],
  canonicalMediaRefs: ReadonlyMap<MediaLocator, CanonicalMediaRef>,
): ContinueWatchingEntry[] {
  return normalizeEntries(
    entries.map((entry) => ({
      ...entry,
      mediaRef: canonicalMediaRefs.get(entry.mediaRef) ?? entry.mediaRef,
    })),
  );
}

export function normalizeEntries(entries: readonly ContinueWatchingEntry[]) {
  const uniqueEntries = new Map<string, ContinueWatchingEntry>();

  for (const entry of [...entries].sort((first, second) =>
    second.updatedAt.localeCompare(first.updatedAt),
  )) {
    if (uniqueEntries.has(entry.mediaRef)) {
      continue;
    }

    const durationSeconds = entry.durationSeconds;
    const positionSeconds =
      durationSeconds === null
        ? entry.positionSeconds
        : Math.min(entry.positionSeconds, durationSeconds);

    if (durationSeconds !== null && durationSeconds > 0 && positionSeconds >= durationSeconds) {
      continue;
    }

    uniqueEntries.set(entry.mediaRef, {
      ...entry,
      sourceRef: progressSourceRef(entry.sourceRef),
      positionSeconds,
    });
  }

  return Array.from(uniqueEntries.values()).slice(0, CONTINUE_WATCHING_ENTRY_LIMIT);
}

export function loadContinueWatchingEntries(owner?: string): ContinueWatchingEntry[] {
  try {
    const serializedEntries = window.localStorage.getItem(
      migrationStorageKey(CONTINUE_WATCHING_STORAGE_KEY, owner),
    );

    if (!serializedEntries) {
      return [];
    }

    const storedEntries: unknown = JSON.parse(serializedEntries);

    return isStoredContinueWatching(storedEntries) ? normalizeEntries(storedEntries.entries) : [];
  } catch {
    return [];
  }
}

export function saveContinueWatchingEntries(
  entries: readonly ContinueWatchingEntry[],
  owner?: string,
): boolean {
  try {
    if (!entries.length) {
      window.localStorage.removeItem(migrationStorageKey(CONTINUE_WATCHING_STORAGE_KEY, owner));
      return true;
    }
    const storedEntries: StoredContinueWatching = {
      version: CONTINUE_WATCHING_STORAGE_VERSION,
      entries: normalizeEntries(entries),
    };

    window.localStorage.setItem(
      migrationStorageKey(CONTINUE_WATCHING_STORAGE_KEY, owner),
      JSON.stringify(storedEntries),
    );
    return true;
  } catch {
    return false;
  }
}
