import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/app/providers/AuthProvider';
import { login, logout, useAuth } from '@/entities/auth';
import { FavoriteProvider, useFavorites } from '@/features/favorite';
import { OpeningHistoryProvider, useOpeningHistory } from '@/features/opening-history';
import { PlaybackSessionProvider, usePlaybackSession } from '@/features/playback-session';
import { recordAccountOpening } from '@/features/opening-history/api/historyApi';
import { addAccountFavorites } from '@/features/favorite/api/favoritesApi';
import { getOwnRating, upsertRating } from '@/entities/rating/api/ratingApi';
import { saveAccountContinueWatching } from '@/features/playback-session/api/continueWatchingApi';

export function Probe() {
  const auth = useAuth(),
    h = useOpeningHistory(),
    f = useFavorites(),
    p = usePlaybackSession();
  window.library = {
    refresh: auth.refresh,
    owner: auth.state.user?.email ?? auth.state.status,
    ready: [h, f, p].every((x) => x.status === 'ready'),
    errors: [h.hasSaveError, !!f.saveErrorMessage, p.hasSyncError],
    history: h.openingHistoryEntries.map((x) => x.mediaRef),
    favorites: [...f.favoriteMediaRefs],
    progress: p.continueWatchingEntries.map((x) => [x.mediaRef, x.positionSeconds]),
    async login(email) {
      auth.setAuthenticated((await login({ email, password: 'fixture-password' })).user);
    },
    async logout() {
      await logout();
      auth.setGuest();
    },
    retry() {
      h.retry();
      f.retry();
      p.retry();
    },
    recordAccountOpening,
    addAccountFavorites,
    getOwnRating,
    upsertRating,
    saveAccountContinueWatching,
  };
  return null;
}
createRoot(document.body).render(
  <QueryClientProvider client={new QueryClient()}>
    <AuthProvider>
      <FavoriteProvider>
        <OpeningHistoryProvider>
          <PlaybackSessionProvider>
            <Probe />
          </PlaybackSessionProvider>
        </OpeningHistoryProvider>
      </FavoriteProvider>
    </AuthProvider>
  </QueryClientProvider>,
);
