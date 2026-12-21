import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { useInboxSync } from '../src/features/release-notifications/useInboxSync';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { renderHook, waitFor } = await import('@testing-library/react');

test('refreshes only matching inboxes in active tabs and stops after unmount', async () => {
  const local = mock(async () => {});
  const other = mock(async () => {});
  const replies = mock(async () => {});
  const guest = mock(async () => {});
  const first = renderHook(() => useInboxSync('releases', local));
  const second = renderHook(() => useInboxSync('releases', other));
  const third = renderHook(() => useInboxSync('replies', replies));
  const disabled = renderHook(() => useInboxSync('releases', guest, false));
  try {
    await first.result.current();
    await waitFor(() => expect(other).toHaveBeenCalledTimes(1));
    second.unmount();
    await first.result.current();
    await Bun.sleep(30);
    expect(local).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
    expect(replies).not.toHaveBeenCalled();
    expect(guest).not.toHaveBeenCalled();
  } finally {
    first.unmount();
    second.unmount();
    third.unmount();
    disabled.unmount();
  }
});
