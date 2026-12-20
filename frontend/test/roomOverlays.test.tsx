import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

GlobalRegistrator.register();
mock.module('../src/entities/auth', () => ({
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const { act, cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { RoomChat } = await import('../src/features/rooms/RoomChat');
const { RoomReactions } = await import('../src/features/rooms/RoomReactions');
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'fullscreenElement');
  localStorage.clear();
});
afterAll(() => GlobalRegistrator.unregister());

function mount() {
  const player = document.createElement('yane-player');
  const slot = document.createElement('div');
  document.body.append(player, slot);
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: player });
  const queryKey = ['account', 'viewer', 'chat', 'room'];
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const old = { id: '1', text: 'История', userId: 'a' };
  client.setQueryData(queryKey, [old]);
  render(
    <QueryClientProvider client={client}>
      <RoomChat
        room={{ id: 'room', members: [] } as import('../src/features/rooms/useRooms').Room}
        chatPlayer={player}
        slot={slot}
      />
      <RoomReactions player={player} roomId="room" frame={{ current: player }} />
    </QueryClientProvider>,
  );
  return { player, client, queryKey, old };
}

test('fullscreen keeps new messages visible during composition without replaying history', async () => {
  const { player, client, queryKey, old } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Чат комнаты' }));
  expect(screen.queryByRole('log')).toBeNull();
  const input = screen.getByLabelText('Сообщение');
  fireEvent.change(input, { target: { value: 'Черновик' } });
  client.setQueryData(queryKey, [old, { ...old, id: '2', text: 'Новое' }]);
  const preview = await screen.findByText('Новое');
  expect(screen.queryByText('История')).toBeNull();
  expect(player.contains(preview)).toBe(true);
  fireEvent.animationEnd(preview.parentElement!);
  expect(screen.queryByText('Новое')).toBeNull();
  fireEvent(player.querySelector('.room-compose')!, new Event('yp-dismiss'));
  expect(screen.queryByLabelText('Сообщение')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Чат комнаты' }));
  expect(screen.getByDisplayValue('Черновик')).toBeTruthy();
});

test('fullscreen keeps focus for consecutive sends by Enter and button until closed', async () => {
  const requests = spyOn(globalThis, 'fetch').mockImplementation(async (_, init) =>
    init?.method === 'POST' ? new Response(null, { status: 204 }) : Response.json({ data: [] }),
  );
  try {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Чат комнаты' }));
    const input = screen.getByLabelText('Сообщение');
    for (const text of ['Первое', 'Второе']) {
      fireEvent.change(input, { target: { value: text } });
      await act(async () => {
        if (text === 'Первое') fireEvent.keyDown(input, { key: 'Enter' });
        else fireEvent.click(screen.getByLabelText('Отправить'));
      });
      expect(await screen.findByDisplayValue('')).toBe(input);
      expect(document.activeElement).toBe(input);
    }
    expect(requests.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
    fireEvent.click(screen.getByLabelText('Закрыть чат'));
    expect(screen.queryByLabelText('Сообщение')).toBeNull();
  } finally {
    requests.mockRestore();
  }
});

test('reactions stay visible even with the old hidden preference', () => {
  localStorage.setItem('hideRoomReactions:viewer', '1');
  const { player } = mount();
  const receive = () =>
    act(() => {
      window.dispatchEvent(new CustomEvent('room-reaction:room', { detail: 'yane-star' }));
    });
  const fullscreen = (value: HTMLElement | null) =>
    act(() => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value });
      document.dispatchEvent(new Event('fullscreenchange'));
    });
  fullscreen(null);
  expect(
    screen
      .getByRole('group', { name: 'Быстрые реакции' })
      .querySelectorAll('.reaction-list button'),
  ).toHaveLength(18);
  expect(screen.queryByRole('button', { name: /Показать реакции|Скрыть реакции/ })).toBeNull();
  receive();
  expect(player.querySelector('.room-bursts .yane-medal')).toBeTruthy();
  fullscreen(player);
  const trigger = screen.getByRole('button', { name: 'Реакции' });
  fireEvent.click(trigger);
  expect(player.querySelectorAll('.reaction-list button').length).toBe(18);
  expect(screen.queryByRole('button', { name: /Показать реакции|Скрыть реакции/ })).toBeNull();
  const panel = player.querySelector('[data-yp-menu][data-yp-surface]')!;
  expect(trigger.getAttribute('aria-controls')).toBe(panel.id);
  fireEvent(panel, new Event('yp-dismiss'));
  expect(player.querySelector('.reaction-list')).toBeNull();
  receive();
  expect(player.querySelector('.room-bursts .yane-medal')).toBeTruthy();
});
