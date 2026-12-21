import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import type { Person } from '../src/features/friends/useFriends';

GlobalRegistrator.register();
mock.module('../src/shared/config/serverTorrent', () => ({ SERVER_TORRENT_ENABLED: false }));
mock.module('../src/entities/auth', () => ({
  me: mock(),
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const { cleanup, render, screen } = await import('@testing-library/react');
const { PeopleCards } = await import('../src/features/friends/PeopleCards');
const { WatchingActivity } = await import('../src/features/friends/FriendActions');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const friend: Person = {
  userId: 'u',
  handle: 'luna',
  displayName: 'Luna',
  isAdmin: false,
  avatarUrl: null,
  status: 'friends',
  watching: 'Шрек',
  watchId: 'watch',
};
function mount(person: Person) {
  const client = new QueryClient();
  client.setQueryData(['account', 'viewer', 'rooms'], { rooms: [], requested: [] });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <PeopleCards profiles={[person]} actions={[person]} />
        <WatchingActivity person={person} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

test('watching is independent of online visibility, with a single request per surface', () => {
  mount(friend);
  expect(screen.queryByText(/в сети/i)).toBeNull();
  expect(screen.getAllByText(/Шрек/)).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Запросить вход' })).toHaveLength(2);
  expect(screen.queryByText('Общий список')).toBeNull();
});

test('a title without a watch ID keeps the shared list available', () => {
  mount({ ...friend, watchId: undefined, online: true });
  expect(screen.getByText('В сети')).toBeTruthy();
  expect(screen.getByText('Общий список').getAttribute('href')).toBe('/profile?tab=friends&with=u');
  expect(screen.queryByText('Запросить вход')).toBeNull();
});

test('non-friends never render stale presence, title or request controls', () => {
  mount({ ...friend, status: 'none', online: true });
  expect(screen.queryByText(/Шрек|В сети|Запросить вход/)).toBeNull();
  expect(screen.getByText('Добавить в друзья')).toBeTruthy();
});

test.each([
  ['incoming', 'Хочет добавить вас в друзья', 'Принять'],
  ['outgoing', 'Заявка отправлена', 'Отменить заявку'],
  ['blocked', 'В блокировках', 'Разблокировать'],
] as const)('%s shows the relationship instead of private activity', (status, label, action) => {
  mount({ ...friend, status, online: true });
  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getByRole('button', { name: action })).toBeTruthy();
  expect(screen.queryByText(/Шрек|В сети|Запросить вход/)).toBeNull();
});
