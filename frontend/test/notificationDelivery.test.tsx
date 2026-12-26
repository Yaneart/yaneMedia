import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { MemoryRouter } from 'react-router';
import { SERVER_TORRENT_ENABLED } from '../src/shared/config/serverTorrent';

GlobalRegistrator.register();
const { act, cleanup, fireEvent, render } = await import('@testing-library/react');
const { NotificationToasts } =
  await import('../src/features/release-notifications/NotificationToasts');
const { NotificationChannels } =
  await import('../src/features/release-notifications/NotificationChannels');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test('only new events for this account appear, can be dismissed and open the inbox', () => {
  const openInbox = mock(() => {});
  const view = render(
    <MemoryRouter>
      <NotificationToasts accountKey="me" openInbox={openInbox} />
    </MemoryRouter>,
  );
  function notify(id: string, accountKey = 'me') {
    const notice = { id, title: 'Заявка ' + id, path: '/#notifications' };
    act(() => {
      window.dispatchEvent(new CustomEvent('yane-notice', { detail: { accountKey, notice } }));
    });
  }
  notify('0', 'other');
  expect(view.queryByRole('listitem')).toBeNull();
  notify('1');
  notify('1');
  notify('2');
  expect(view.getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(view.getAllByLabelText('Закрыть уведомление')[0]);
  expect(openInbox).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('Заявка 1'));
  expect(openInbox).toHaveBeenCalledTimes(1);
  expect(view.queryByRole('listitem')).toBeNull();
  view.unmount();
  const reloaded = render(
    <MemoryRouter>
      <NotificationToasts accountKey="me" openInbox={openInbox} />
    </MemoryRouter>,
  );
  expect(reloaded.queryByRole('listitem')).toBeNull();
});

test('channel toggles are independent, respect mode and block repeat changes', () => {
  const change = mock(() => {});
  const props = { muted: ['reply.site'], onChange: change };
  const view = render(<NotificationChannels {...props} />);
  fireEvent.click(view.getByText('Где получать уведомления'));
  expect(!!view.queryByText('Приглашение смотреть вместе')).toBe(!SERVER_TORRENT_ENABLED);
  const checkbox = view.getByLabelText('Ответ на комментарий · Сайт') as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  fireEvent.click(checkbox);
  const pending = { channel: 'reply.site', enabled: true };
  expect(change).toHaveBeenCalledWith(pending);
  view.rerender(<NotificationChannels {...props} pending={pending} />);
  expect(checkbox.checked).toBe(true);
  fireEvent.click(view.getByLabelText('Ответ на комментарий · Telegram'));
  expect(change).toHaveBeenCalledTimes(1);
});

test('only a visible tab displays and acknowledges socket notices', async () => {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const refresh = mock(() => {});
  mock.module('@/entities/auth', () => ({
    getAuthAccountKey: () => 'me',
    me: mock(),
    useAuth: () => ({ refresh }),
  }));
  const { useFriendsLive } = await import('../src/features/friends/useFriends');
  const original = globalThis.WebSocket;
  const send = mock((_message: string) => {});
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    send = send;
    onopen!: () => void;
    onmessage!: (event: { data: string }) => void;
    constructor() {
      sockets.push(this);
    }
    close() {}
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  function Shell() {
    useFriendsLive('me');
    return <NotificationToasts accountKey="me" openInbox={() => {}} />;
  }
  const client = new QueryClient();
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Shell />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const [socket] = sockets;
    act(() => socket.onopen());
    const event = {
      data: 'notice:' + JSON.stringify({ id: 'abc', title: 'Заявка', path: '/#notifications' }),
    };
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    act(() => socket.onmessage(event));
    expect(send).toHaveBeenLastCalledWith('hidden');
    expect(view.queryByText('Заявка')).toBeNull();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    act(() => socket.onmessage(event));
    expect(send).toHaveBeenLastCalledWith('received:abc');
    expect(view.getByText('Заявка')).toBeTruthy();
  } finally {
    cleanup();
    Reflect.deleteProperty(document, 'hidden');
    globalThis.WebSocket = original;
    client.clear();
  }
});
