import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
mock.module('@/entities/auth', () => ({
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, render } = await import('@testing-library/react');
const { RoomReactions } = await import('../src/features/rooms/RoomReactions');

afterAll(() => GlobalRegistrator.unregister());

test('reaction overlay stays slotted while controls follow fullscreen and player changes', () => {
  const frame = document.createElement('div');
  const player = document.createElement('yane-player');
  frame.append(player);
  const client = new QueryClient();
  const view = (target: HTMLElement | null) => (
    <QueryClientProvider client={client}>
      <RoomReactions roomId="test" frame={{ current: frame }} player={target} />
    </QueryClientProvider>
  );
  const { unmount, rerender, container } = render(view(null));
  const layer = '.room-bursts[slot="overlay"]';
  const control = 'button[slot="controls"][data-yp-control]';
  function fullscreen(value: HTMLElement | null) {
    act(() => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value });
      document.dispatchEvent(new Event('fullscreenchange'));
    });
  }
  try {
    expect(frame.querySelector(layer)?.parentNode === frame).toBe(true);
    rerender(view(player));
    const overlay = player.querySelector(layer);
    expect(overlay).not.toBeNull();
    expect(container.querySelector('.reaction-tray')).not.toBeNull();
    fullscreen(player);
    expect(player.querySelector(control)).not.toBeNull();
    expect(container.querySelector('.reaction-tray')).toBeNull();
    expect(player.querySelector(layer) === overlay).toBe(true);
    fullscreen(null);
    expect(player.querySelector(control)).toBeNull();
    expect(container.querySelector('.reaction-tray')).not.toBeNull();
    expect(player.querySelector(layer) === overlay).toBe(true);
  } finally {
    unmount();
    Reflect.deleteProperty(document, 'fullscreenElement');
  }
  expect(frame.querySelector(layer)).toBeNull();
});
