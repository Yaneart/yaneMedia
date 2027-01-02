import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PrivateProfile } from '../src/entities/profile';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const original = globalThis.WebSocket;
afterAll(async () => {
  // Let React finish scheduled work while window is still available.
  await new Promise((resolve) => setTimeout(resolve, 0));
  globalThis.WebSocket = original;
  return GlobalRegistrator.unregister();
});

const refresh = mock();
mock.module('../src/entities/auth', () => ({
  useAuth: () => ({ refresh, state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
  me: mock(),
}));
const api = await import('../src/shared/api');
const apiRequest = mock();
mock.module('../src/shared/api', () => ({ ...api, apiRequest }));
mock.module('../src/widgets/library-page', () => ({
  useLibraryMedia: () => ({ mediaByRequestedRef: new Map(), isLoading: false }),
}));
const { render, screen, waitFor } = await import('@testing-library/react');
const { FriendsPanel } = await import('../src/pages/profile/ui/FriendsPanel');
const { useFriendsLive } = await import('../src/features/friends/useFriends');

test('a refresh during first load supersedes the old watchlist and revocation closes it', async () => {
  const sockets: Socket[] = [];
  class Socket {
    constructor() {
      sockets.push(this);
    }
    onmessage?: (event: { data: string }) => void;
    close() {}
  }
  Object.assign(globalThis, { WebSocket: Socket });
  const client = new QueryClient();
  const peer = {
    userId: 'user',
    handle: 'luna',
    displayName: 'Luna',
    avatarUrl: null,
    status: 'friends',
  };
  const ref = 'work_bbbbbbbb-0000-4000-8000-000000000001';
  const first = Promise.withResolvers<string[]>();
  let reads = 0;
  let revoked = false;
  apiRequest.mockImplementation(async (path: string) => {
    if (path === '/friends/directory') return revoked ? [] : [peer];
    if (path === '/friends/inbox') return { items: [] };
    if (path === '/rooms/watchlist/user') return ++reads === 1 ? first.promise : [ref];
    throw new Error(path);
  });
  function Panel() {
    useFriendsLive('viewer');
    return <FriendsPanel profile={{ handle: 'me', displayName: 'Me' } as PrivateProfile} />;
  }
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/profile/watchlist/luna']}>
        <Routes>
          <Route path="/profile/watchlist/:peerHandle" element={<Panel />} />
          <Route path="/profile/friends" element={<div>Left</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  try {
    await waitFor(() => expect(reads).toBe(1));
    sockets[0].onmessage!({ data: 'refresh' });
    first.resolve([]);
    await waitFor(() => expect(reads).toBe(2));
    const link = await screen.findByRole('link', { name: 'Пригласить' });
    expect(link.getAttribute('href')).toContain(ref + '?invite=luna');
    expect(screen.getByText('Название недоступно')).toBeTruthy();
    revoked = true;
    sockets[0].onmessage!({ data: 'refresh' });
    await screen.findByText('Left');
    expect(screen.queryByText('Пригласить')).toBeNull();
  } finally {
    view.unmount();
    client.clear();
  }
});
