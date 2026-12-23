import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { ReactNode } from 'react';
import type { PublicProfile } from '../src/entities/profile';
import { routePaths } from '../src/shared/routing/routes';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());

const profile: PublicProfile = {
  handle: 'viewer',
  displayName: 'Viewer',
  joinedAt: '2026-01-01',
  counts: { reviews: 0, comments: 0, ratings: 0, favorites: 0 },
  visibility: { ratings: true, favorites: true },
  avatarUrl: null,
  bio: '',
};
const auth = await import('../src/entities/auth');
mock.module('../src/entities/auth', () => ({
  ...auth,
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
mock.module('../src/entities/profile/ui/ProfileHeader', () => ({
  ProfileHeader: ({ actions, initial }: { actions: ReactNode; initial: string }) => (
    <>
      <span>{initial}</span>
      {actions}
    </>
  ),
}));
const friends = await import('../src/features/friends/useFriends');
mock.module('../src/features/friends/useFriends', () => ({
  ...friends,
  useFriends: () => ({}),
}));
mock.module('../src/pages/profile/ui/FriendsPanel', () => ({ FriendsPanel: () => null }));
const access = await import('../src/features/social-access');
mock.module('../src/features/social-access', () => ({
  ...access,
  useRestoreSocialAction: () => {},
}));
const data = await import('../src/features/social-data');
mock.module('../src/features/social-data', () => ({
  ...data,
  privateProfileQueryOptions: () => ({ queryKey: ['profile'], queryFn: async () => profile }),
  profileSettingsQueryOptions: () => ({ queryKey: ['settings'], queryFn: async () => ({}) }),
}));

const { act, fireEvent, render, screen } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { createMemoryRouter, RouterProvider } = await import('react-router');
const { loadProfilePage } = await import('../src/app/router/socialRouteLoaders');
const { PublicProfileHeader } = await import('../src/pages/public-profile/ui/PublicProfileHeader');

test('profile link preloads on focus and pointer entry and supports direct public URLs', async () => {
  const { default: ProfilePage } = await loadProfilePage();
  const preload = mock(() => {});
  const routes = [
    { path: routePaths.profile, element: <ProfilePage preloadPublicProfile={preload} /> },
    {
      path: routePaths.publicProfile,
      element: <PublicProfileHeader profile={profile} isOwner />,
    },
  ];
  const router = createMemoryRouter(routes, { initialEntries: ['/profile?tab=friends'] });
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const link = await screen.findByRole('link', { name: /Как видят другие/ });
  expect(screen.getByText('V')).toBeTruthy();
  expect(preload).not.toHaveBeenCalled();
  fireEvent.focus(link);
  expect(preload).toHaveBeenCalledTimes(1);
  fireEvent.pointerOver(link);
  expect(preload).toHaveBeenCalledTimes(2);
  expect(router.state.location.pathname).toBe('/profile');
  fireEvent.click(link);
  const edit = await screen.findByRole('link', { name: /Редактировать/ });
  expect(router.state.location.pathname).toBe('/u/viewer');
  expect(screen.getByText('V')).toBeTruthy();
  expect(edit.getAttribute('href')).toBe('/profile?edit=profile');
  await act(() => router.navigate(-1));
  expect(await screen.findByRole('link', { name: /Как видят другие/ })).toBeTruthy();
  expect(router.state.location.search).toBe('?tab=friends');
  view.unmount();
  router.dispose();
  client.clear();

  const direct = createMemoryRouter(routes, { initialEntries: ['/u/viewer'] });
  expect(direct.state.matches.at(-1)?.params.handle).toBe('viewer');
  const page = render(<RouterProvider router={direct} />);
  expect(screen.getByRole('link', { name: /Редактировать/ }).getAttribute('href')).toBe(
    '/profile?edit=profile',
  );
  page.unmount();
  direct.dispose();
});
