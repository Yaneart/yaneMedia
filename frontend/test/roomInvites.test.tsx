import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

GlobalRegistrator.register();
mock.module('../src/shared/config/serverTorrent', () => ({ SERVER_TORRENT_ENABLED: false }));
mock.module('../src/entities/auth', () => ({
  me: mock(),
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const apiRequest = mock(async (_path: string, _options: RequestInit) => ({
  rooms: [],
  code: 'ABCDEFGH',
  mediaRef: 'shrek',
  episode: null,
}));
const api = await import('../src/shared/api');
mock.module('../src/shared/api', () => ({ ...api, apiRequest }));
const { cleanup, render, screen, fireEvent, waitFor } = await import('@testing-library/react');
const { RoomNotice, WatchNotice } = await import('../src/features/rooms/RoomInvites');
afterEach(() => {
  cleanup();
  apiRequest.mockClear();
});
afterAll(() => GlobalRegistrator.unregister());

const item = {
  id: 'new',
  sender: { userId: 'sender', displayName: 'Luna', handle: 'luna', avatarUrl: null },
  invitationId: 'ticket',
  title: 'Шрек',
  episode: null,
  mediaRef: 'shrek',
  expiresAt: Date.now() + 600000,
};
function mount(active = false, request = false, expiresAt = item.expiresAt) {
  const onClose = mock();
  const client = new QueryClient();
  client.setQueryData(['account', 'viewer', 'rooms'], {
    rooms: active ? [{ id: 'old', owner: true, title: 'Разделение' }] : [],
  });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        {request ? (
          <WatchNotice
            onClose={onClose}
            item={{
              id: item.id,
              sender: item.sender,
              title: item.title,
              existing: false,
              expiresAt,
            }}
          />
        ) : (
          <RoomNotice item={{ ...item, expiresAt }} onClose={onClose} />
        )}
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return onClose;
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
async function check(path: string, body: object) {
  await waitFor(() =>
    expect(apiRequest.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(
      1,
    ),
  );
  const [url, options] = apiRequest.mock.calls[0];
  expect(url).toBe('/rooms/' + path);
  expect(JSON.parse(String(options.body))).toEqual(body);
}

test('the sender opens a profile without answering the invitation', () => {
  const close = mount();
  const profile = screen.getByRole('link', { name: /Luna/ });
  expect(profile.getAttribute('href')).toBe('/u/luna');
  fireEvent.click(profile);
  expect(close).toHaveBeenCalledTimes(1);
  expect(apiRequest).not.toHaveBeenCalled();
});

test('the final minute is highlighted on a request', () => {
  mount(false, true, Date.now() + 45000);
  const timer = screen.getByRole('timer');
  expect(timer.textContent).toContain('0:45');
  expect(timer.classList.contains('text-error')).toBe(true);
});

test('stale invitations have no actions while waiting for a refresh', () => {
  mount(false, false, Date.now() - 1);
  expect(screen.getByRole('timer').textContent).toContain('Истекло');
  expect(screen.queryByRole('button')).toBeNull();
});

test('switching rooms requires confirmation and can be cancelled', async () => {
  mount(true);
  expect(screen.queryByText(/закроется/)).toBeNull();
  click('Смотреть вместе');
  expect(screen.getByRole('alertdialog').textContent).toContain('«Разделение» закроется для всех');
  click('Отмена');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(apiRequest).not.toHaveBeenCalled();
  click('Смотреть вместе');
  click('Перейти');
  await check('new/join', { invitationId: 'ticket', replaceRoomId: 'old' });
});
test('declining leaves the current room untouched', async () => {
  mount(true);
  click('Отклонить');
  await check('new/decline', { invitationId: 'ticket' });
});
test('joining directly without an active room', async () => {
  mount();
  click('Смотреть вместе');
  await check('new/join', { invitationId: 'ticket' });
});
test('a request to create a room sends approval instead of joining', async () => {
  mount(false, true);
  click('Создать комнату');
  await check('requests/new/approve', {});
});
