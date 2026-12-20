import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
const { act, renderHook, waitFor } = await import('@testing-library/react');
const { usePlayerChat } = await import('../src/features/rooms/usePlayerChat');
afterAll(() => GlobalRegistrator.unregister());

test('chat follows theater and fullscreen without accessing the player shadow tree', async () => {
  const player = document.createElement('yane-player');
  const original = window.matchMedia;
  window.matchMedia = () => original.call(window, 'all');
  const { result, unmount, rerender } = renderHook(
    (element: HTMLElement | null) => usePlayerChat(element),
    { initialProps: player as HTMLElement | null },
  );
  function theater(enabled: boolean) {
    act(() => {
      player.toggleAttribute('theater', enabled);
      player.dispatchEvent(new Event('yp-theaterchange'));
    });
  }
  function fullscreen(element: Element | null) {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: element });
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
    });
  }
  try {
    expect(result.current).toBeNull();
    theater(true);
    await waitFor(() => expect(result.current?.control).toBe(player));
    const control = result.current?.control;
    expect(result.current?.overlay).toBeNull();
    fullscreen(player);
    expect(result.current?.control).toBe(control);
    expect(result.current?.overlay).toBe(player);
    expect(player.shadowRoot).toBeNull();
    fullscreen(null);
    expect(result.current?.overlay).toBeNull();
    theater(false);
    await waitFor(() => expect(result.current).toBeNull());

    fullscreen(player);
    expect(result.current?.overlay).toBe(player);
    rerender(null);
    expect(result.current).toBeNull();
    theater(true);
    expect(result.current).toBeNull();
    rerender(player);
    expect(result.current?.overlay).toBe(player);
  } finally {
    unmount();
    Reflect.deleteProperty(document, 'fullscreenElement');
    window.matchMedia = original;
  }

  expect(player.childElementCount).toBe(0);
});
