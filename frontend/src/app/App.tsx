import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { PlaybackSessionProvider } from '@/features/playback-session';
import { FavoriteProvider } from '@/features/favorite';
import { OpeningHistoryProvider } from '@/features/opening-history';
import { ThemeProvider } from '@/features/theme';
import { UserMediaCanonicalization } from '@/features/user-media-canonicalization';
import { AuthProvider } from '@/app/providers/AuthProvider';
import { RouterProvider } from 'react-router/dom';
import { router } from './router/router';
import { queryClient } from './providers/queryClient';
import {
  editorialQueryPersistOptions,
  isEditorialQueryKey,
} from './providers/editorialQueryPersistence';

function revalidateRestoredEditorialQueries() {
  return queryClient.invalidateQueries({
    predicate: (query) => isEditorialQueryKey(query.queryKey),
    refetchType: 'active',
  });
}

function App() {
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={editorialQueryPersistOptions}
      onSuccess={revalidateRestoredEditorialQueries}
    >
      <ThemeProvider>
        <AuthProvider>
          <FavoriteProvider>
            <OpeningHistoryProvider>
              <PlaybackSessionProvider>
                <UserMediaCanonicalization />
                <RouterProvider router={router} />
              </PlaybackSessionProvider>
            </OpeningHistoryProvider>
          </FavoriteProvider>
        </AuthProvider>
      </ThemeProvider>
    </PersistQueryClientProvider>
  );
}
export default App;
