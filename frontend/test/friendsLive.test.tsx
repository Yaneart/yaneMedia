import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { ReactNode } from 'react';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const original = globalThis.WebSocket;
afterAll(() => {
  globalThis.WebSocket = original;
  return GlobalRegistrator.unregister();
});

const refresh = mock();
mock.module('../src/entities/auth', () => ({
  me: async () => ({ user: {} }),
  getAuthAccountKey: () => 'viewer',
  useAuth: () => ({ refresh }),
}));
const { renderHook, waitFor } = await import('@testing-library/react');
const { useFriendsLive } = await import('../src/features/friends/useFriends');

const sockets: Socket[] = [];
class Socket {
  static OPEN = 1;
  readyState = 0;
  send = mock();
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor() {
    sockets.push(this);
  }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.();
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
}

test('presence and voice share the current connection across a reconnect', async () => {
  Object.assign(globalThis, { WebSocket: Socket });
  const client = new QueryClient();
  const rooms = client.getQueryCache().build(client, { queryKey: ['account', 'viewer', 'rooms'] });
  const { result, unmount, rerender } = renderHook(
    (title: string) => useFriendsLive('viewer', title, 'room\n'),
    {
      initialProps: 'Film',
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const getSocket = result.current;
  expect(getSocket()).toBeUndefined();
  sockets[0].open();
  expect<object | undefined>(getSocket()).toBe(sockets[0]);
  expect(rooms.state.isInvalidated).toBe(true);
  const suffix = '\nroom\n';
  expect(sockets[0].send).toHaveBeenCalledWith('watching:Film' + suffix);
  sockets[0].close();
  rerender('Next');
  expect(getSocket()).toBeUndefined();
  await waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2500 });
  expect(getSocket()).toBeUndefined();
  sockets[1].open();
  expect<object | undefined>(getSocket()).toBe(sockets[1]);
  expect(sockets[1].send).toHaveBeenCalledWith('watching:Next' + suffix);
  unmount();
  expect(getSocket()).toBeUndefined();
  expect(sockets[1].readyState).toBe(3);
  client.clear();
});

test.each(['chat', 'open'])('%s replaces a pending first read of room chat', async (event) => {
  Object.assign(globalThis, { WebSocket: Socket });
  const client = new QueryClient();
  const first = Promise.withResolvers<string[]>();
  let reads = 0;
  const history = new QueryObserver(client, {
    queryKey: ['account', 'viewer', 'chat', 'room'],
    queryFn: async () => (++reads === 1 ? first.promise : ['new']),
  });
  const unsubscribe = history.subscribe(() => {});
  const view = renderHook(() => useFriendsLive('viewer'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  try {
    const socket = sockets.at(-1)!;
    socket.onmessage?.({ data: 'chat:other' });
    expect(reads).toBe(1);
    if (event === 'open') socket.open();
    else socket.onmessage?.({ data: 'chat:room' });
    first.resolve([]);
    await waitFor(() => expect(history.getCurrentResult().data).toEqual(['new']));
  } finally {
    unsubscribe();
    view.unmount();
    client.clear();
  }
});
