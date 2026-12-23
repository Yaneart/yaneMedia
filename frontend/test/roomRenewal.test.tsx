import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
mock.module('@/entities/auth', () => ({
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'owner',
}));
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, cleanup, render } = await import('@testing-library/react');
const { useRoomRenewal } = await import('../src/features/rooms/useRooms');

const owner = { id: 'movie', owner: true, playback: { playing: false } };
function Player({ room }: { room?: typeof owner }) {
  useRoomRenewal(room);
  return null;
}
function tab(client: InstanceType<typeof QueryClient>, room?: typeof owner) {
  return (
    <QueryClientProvider client={client}>
      <Player room={room} />
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  mock.restore();
});
afterAll(() => GlobalRegistrator.unregister());

test('timeout aborts a stalled request and skips ticks until fetch settles', async () => {
  const client = new QueryClient();
  const invalidate = spyOn(client, 'invalidateQueries');
  const intervals = spyOn(window, 'setInterval');
  const timeouts = spyOn(window, 'setTimeout');
  let rejectRequest!: (error: Error) => void;
  const stalled = new Promise<Response>((_, reject) => {
    rejectRequest = reject;
  });
  const fetch = spyOn(globalThis, 'fetch').mockReturnValue(stalled);
  const view = render(tab(client, owner));
  const [url, init] = fetch.mock.calls[0]!;
  expect(String(url)).toEndWith('/rooms/movie/reconnect');
  expect(init?.method).toBe('POST');
  const [abort] = timeouts.mock.calls.find(([, delay]) => delay === 10_000)!;
  const [tick] = intervals.mock.calls.find(([, delay]) => delay === 20_000)!;
  (abort as () => void)();
  expect(init?.signal?.aborted).toBe(true);
  await act(async () => {
    for (let i = 0; i < 6; i++) (tick as () => void)();
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => rejectRequest(new Error('timeout')));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['account', 'owner', 'rooms'] });
  fetch.mockResolvedValue(Response.json({ data: {} }));
  await act(async () => (tick as () => Promise<void>)());
  expect(fetch).toHaveBeenCalledTimes(2);
  view.unmount();
  (tick as () => void)();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('paused owner tabs renew independently and leaving cancels without refreshing rooms', async () => {
  const client = new QueryClient();
  const invalidate = spyOn(client, 'invalidateQueries');
  const clear = spyOn(window, 'clearInterval');
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    (_, init) =>
      new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('left')));
      }),
  );
  const first = render(tab(client, owner));
  const second = render(tab(new QueryClient(), owner));
  first.rerender(tab(client, { ...owner, playback: { playing: true } }));
  expect(fetch).toHaveBeenCalledTimes(2);
  const [a, b] = fetch.mock.calls.map(([, init]) => init!.signal!);
  first.rerender(tab(client));
  expect(a!.aborted).toBe(true);
  expect(b!.aborted).toBe(false);
  first.rerender(tab(client, { ...owner, owner: false }));
  second.unmount();
  await act(async () => {});
  expect(b!.aborted).toBe(true);
  expect(clear).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(invalidate).not.toHaveBeenCalled();
});
