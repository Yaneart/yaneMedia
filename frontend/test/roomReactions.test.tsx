import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
mock.module('@/entities/auth', () => ({
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { render } = await import('@testing-library/react');
const { RoomReactions } = await import('../src/features/rooms/RoomReactions');

afterAll(() => GlobalRegistrator.unregister());

test('reactions follow fullscreen host, inner fullscreen and exit', () => {
  const frame = document.createElement('div');
  const host = document.createElement('yane-player');
  const root = host.attachShadow({ mode: 'open' });
  const inner = document.createElement('div');
  root.append(inner);
  frame.append(host);
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <RoomReactions roomId="test" frame={{ current: frame }} />
    </QueryClientProvider>,
  );
  const layer = frame.lastElementChild;
  expect(layer).not.toBe(host);
  function fullscreen(full: Element | null, nested: Element | null) {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: full });
    Object.defineProperty(root, 'fullscreenElement', { configurable: true, value: nested });
    document.dispatchEvent(new Event('fullscreenchange'));
  }
  try {
    fullscreen(host, null);
    expect(layer?.parentNode === root).toBe(true);
    fullscreen(host, inner);
    expect(layer?.parentNode === inner).toBe(true);
    fullscreen(null, null);
    expect(layer?.parentNode === frame).toBe(true);
  } finally {
    unmount();
    Reflect.deleteProperty(document, 'fullscreenElement');
  }
  expect(layer?.parentNode).toBeNull();
});
