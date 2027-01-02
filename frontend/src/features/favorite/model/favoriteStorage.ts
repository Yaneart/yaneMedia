import { migrationStorageKey } from '@/entities/auth';
import {
  isMediaRef,
  type CanonicalMediaRef,
  type MediaLocator,
  type MediaRef,
} from '@/entities/media';

const FAVORITES_STORAGE_KEY = 'yanemedia-favorites';
const FAVORITES_STORAGE_VERSION = 2;
const LEGACY_FAVORITES_STORAGE_VERSION = 1;

type StoredFavorites = {
  version: typeof FAVORITES_STORAGE_VERSION | typeof LEGACY_FAVORITES_STORAGE_VERSION;
  mediaRefs: MediaRef[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStoredFavorites(value: unknown): value is StoredFavorites {
  return (
    isRecord(value) &&
    (value.version === FAVORITES_STORAGE_VERSION ||
      value.version === LEGACY_FAVORITES_STORAGE_VERSION) &&
    Array.isArray(value.mediaRefs) &&
    value.mediaRefs.every(isMediaRef)
  );
}

export function canonicalizeFavoriteMediaRefs(
  mediaRefs: ReadonlySet<MediaRef>,
  canonicalMediaRefs: ReadonlyMap<MediaLocator, CanonicalMediaRef>,
): Set<MediaRef> {
  return new Set([...mediaRefs].map((mediaRef) => canonicalMediaRefs.get(mediaRef) ?? mediaRef));
}

export function loadFavoriteMediaRefs(owner?: string): Set<MediaRef> {
  try {
    const serializedFavorites = window.localStorage.getItem(
      migrationStorageKey(FAVORITES_STORAGE_KEY, owner),
    );

    if (!serializedFavorites) {
      return new Set();
    }

    const storedFavorites: unknown = JSON.parse(serializedFavorites);

    if (!isStoredFavorites(storedFavorites)) {
      return new Set();
    }

    return new Set(storedFavorites.mediaRefs);
  } catch {
    return new Set();
  }
}

export function saveFavoriteMediaRefs(mediaRefs: ReadonlySet<MediaRef>, owner?: string): boolean {
  try {
    if (mediaRefs.size === 0) {
      window.localStorage.removeItem(migrationStorageKey(FAVORITES_STORAGE_KEY, owner));
      return true;
    }

    const storedFavorites: StoredFavorites = {
      version: FAVORITES_STORAGE_VERSION,
      mediaRefs: Array.from(mediaRefs),
    };

    window.localStorage.setItem(
      migrationStorageKey(FAVORITES_STORAGE_KEY, owner),
      JSON.stringify(storedFavorites),
    );
    return true;
  } catch {
    return false;
  }
}
