import { afterAll, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
const { act, renderHook } = await import('@testing-library/react');
const { usePosterRetry } = await import('../src/entities/media/model/usePosterRetry');
afterAll(() => GlobalRegistrator.unregister());

test('retries three times, then waits for reconnect or a different poster', () => {
  const { result, rerender, unmount } = renderHook((url: string) => usePosterRetry(url), {
    initialProps: 'poster.jpg',
  });
  const timers = spyOn(window, 'setTimeout');
  try {
    for (const delay of [5000, 15000, 45000]) {
      act(() => result.current.onFailure());
      expect(result.current.failed).toBe(true);
      const [retry, ms] = timers.mock.calls.at(-1)!;
      expect(ms).toBe(delay);
      act(() => retry());
      expect(result.current.failed).toBe(false);
    }
    timers.mockClear();
    act(() => result.current.onFailure());
    expect(result.current.failed).toBe(true);
    expect(timers).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.failed).toBe(false);
    act(() => result.current.onFailure());
    rerender('another.jpg');
    expect(result.current.failed).toBe(false);
  } finally {
    unmount();
    timers.mockRestore();
  }
});
