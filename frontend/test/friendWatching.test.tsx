import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import type { Room } from '../src/features/rooms/useRooms';
import type { Person } from '../src/features/friends/useFriends';

GlobalRegistrator.register();
mock.module('../src/shared/config/serverTorrent', () => ({ SERVER_TORRENT_ENABLED: false }));
mock.module('../src/entities/auth', () => ({
  me: mock(),
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const api = await import('../src/shared/api');
const apiRequest = mock(async (path: string, _options: RequestInit) =>
  path === '/friends/directory'
    ? [friend, member, { ...friend, userId: 'other', displayName: 'Other', status: 'incoming' }]
    : { rooms: [room] },
);
mock.module('../src/shared/api', () => ({ ...api, apiRequest }));
const { RoomToolbar } = await import('../src/pages/media/ui/RoomToolbar');
const { WatchTargetContext } = await import('../src/features/friends/WatchingContext');
const { cleanup, render, screen, fireEvent, within, waitFor } =
  await import('@testing-library/react');
const { PeopleCards, WatchingActivity, FriendActions } = await import('../src/widgets/people');
afterEach(() => {
  cleanup();
  apiRequest.mockClear();
});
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
  expect(screen.getByText('Общий список').getAttribute('href')).toBe('/profile/watchlist/luna');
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

const member = { ...friend, userId: 'member', handle: 'member', displayName: 'Member' };
const room: Room = {
  id: 'room',
  code: 'ABCDEFGH',
  mediaRef: 'shrek',
  episode: null,
  title: 'Шрек',
  owner: true,
  generation: 1,
  wait: false,
  waitingFor: [],
  statuses: {},
  serverTime: 0,
  playback: { version: 1, updatedAt: 0, playing: false, positionSeconds: 0 },
  members: [member],
  control: 'owner',
};

test.each(['profile', 'guests'])('invites the selected friend from %s', async (surface) => {
  const client = new QueryClient();
  client.setQueryData(['account', 'viewer', 'rooms'], { rooms: [room] });
  const setTarget = mock((_target?: string) => {});
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <WatchTargetContext value={setTarget}>
          {surface === 'profile' ? (
            <FriendActions person={friend} inProfile />
          ) : (
            <RoomToolbar
              room={room}
              content={room}
              authenticated
              requestedRoom={null}
              player={null}
            />
          )}
        </WatchTargetContext>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  if (surface === 'profile') {
    fireEvent.click(screen.getByRole('button', { name: 'В друзьях' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Пригласить' }));
  } else {
    expect(setTarget).toHaveBeenCalledWith('room\n');
    expect(apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Смотреть вместе'));
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }));
    await screen.findByText('Luna');
    const search = screen.getByRole('searchbox', { name: 'Поиск друзей' });
    fireEvent.change(search, { target: { value: ' @LUN ' } });
    expect(screen.getByText('Luna')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByText('Друзья не найдены')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }));
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole('button', { name: 'Очистить поиск' })).toBeNull();
    const group = within(screen.getByText('Статус скрыт').closest('section')!);
    expect(group.getByText('Luna')).toBeTruthy();
    expect(screen.queryByText(/Member|Other/)).toBeNull();
    fireEvent.click(group.getByRole('button', { name: 'Пригласить' }));
  }
  await waitFor(() =>
    expect(
      apiRequest.mock.calls
        .filter(([, o]) => o.method === 'POST')
        .map(([path, o]) => [path, JSON.parse(String(o.body))]),
    ).toEqual([['/rooms/room/invite', { userId: 'u' }]]),
  );
  view.unmount();
  if (surface === 'guests') expect(setTarget).toHaveBeenLastCalledWith(undefined);
});
