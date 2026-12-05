import type { CanonicalMediaRef, MediaLocator, MediaRef } from '@/entities/media';
import { createContext } from 'react';

export type FavoriteContextValue = {
  favoriteMediaRefs: ReadonlySet<MediaRef>;
  status: 'loading' | 'ready' | 'error';
  storageMode: 'guest' | 'account' | 'unavailable';
  canUpdateFavorites: boolean;
  saveErrorMessage?: string;
  dismissSaveError: () => void;
  isFavorite: (mediaRef: MediaRef) => boolean;
  isFavoriteUpdating: (mediaRef: MediaRef) => boolean;
  addFavorite: (mediaRef: MediaRef) => void;
  removeFavorite: (mediaRef: MediaRef) => void;
  toggleFavorite: (mediaRef: MediaRef) => void;
  canonicalizeFavorites: (canonicalMediaRefs: ReadonlyMap<MediaLocator, CanonicalMediaRef>) => void;
  retry: () => void;
};

export const FavoriteContext = createContext<FavoriteContextValue | null>(null);
