import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

GlobalRegistrator.register();
const apiRequest = mock(async (_path: string, _init: RequestInit): Promise<unknown> => undefined);
const api = await import('../src/shared/api');
mock.module('../src/shared/api', () => ({ ...api, apiRequest }));
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { usePushNotifications } =
  await import('../src/features/release-notifications/usePushNotifications');
const { clearAccountQueries } = await import('../src/entities/auth');

const device = {
  options: {},
  toJSON: () => ({ endpoint: 'endpoint', keys: { auth: 'auth', p256dh: 'key' } }),
};
const subscribe = mock(async () => device);
const pushManager = { subscribe, getSubscription: async () => null };
Object.defineProperties(window, {
  isSecureContext: { value: true },
  PushManager: { value: class {} },
  Notification: { value: { permission: 'granted' } },
});
Object.defineProperty(navigator, 'serviceWorker', {
  value: { getRegistration: async () => ({ active: true, pushManager }) },
});

afterEach(() => {
  cleanup();
  apiRequest.mockClear();
  subscribe.mockClear();
});
afterAll(() => GlobalRegistrator.unregister());

const key = ['account', 'A', 'push-notification-settings'];
const settings = {
  accountKey: 'A',
  sessionKey: 'session-A',
  enabled: false,
  subscribed: false,
  publicKey: 'key',
};

async function mount(
  write: (method: string) => Promise<unknown> = async () => ({ enabled: true }),
  owner = 'A',
) {
  const client = new QueryClient();
  const writes: RequestInit[] = [];
  apiRequest.mockImplementation(async (_, init) => {
    if (!init.method) return { ...settings, accountKey: owner, sessionKey: 'session-' + owner };
    writes.push(init);
    return write(init.method);
  });
  const hook = renderHook((account) => usePushNotifications(account), {
    initialProps: 'A',
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => {
    expect(hook.result.current.settings.isError || Boolean(hook.result.current.settings.data)).toBe(
      true,
    );
    expect(hook.result.current.pending).toBe(false);
  });
  async function switchAccount() {
    owner = 'B';
    hook.rerender('B');
    await waitFor(() => {
      expect(hook.result.current.settings.data?.accountKey).toBe('B');
      expect(hook.result.current.pending).toBe(false);
    });
  }
  return { ...hook, client, writes, switchAccount };
}

test('enables push using the initiating session for both writes', async () => {
  const { result, writes } = await mount();
  await act(() => result.current.change(true));
  expect(writes.map((w) => w.method)).toEqual(['PUT', 'PATCH']);
  for (const write of writes) {
    expect(JSON.parse(String(write.body)).sessionKey).toBe('session-A');
  }
  await waitFor(() => expect(result.current.checked).toBe(true));
});

for (const stop of ['account', 'unmount', 'clear', 'session']) {
  test(`delayed subscribe stops after ${stop}`, async () => {
    const gate = Promise.withResolvers<typeof device>();
    subscribe.mockImplementationOnce(() => gate.promise);
    const { result, client, writes, switchAccount, unmount } = await mount();
    let done!: Promise<void>;
    act(() => {
      done = result.current.change(true);
    });
    expect(subscribe).toHaveBeenCalledTimes(1);
    if (stop === 'account') await switchAccount();
    if (stop === 'unmount') unmount();
    if (stop === 'clear') clearAccountQueries(client, 'A');
    if (stop === 'session') {
      client.setQueryData(key, { ...settings, sessionKey: 'new' });
      await waitFor(() => expect(result.current.settings.data?.sessionKey).toBe('new'));
      expect(result.current.pending).toBe(false);
    }
    await act(async () => {
      gate.resolve(device);
      await done;
    });
    expect(writes).toHaveLength(0);
    if (stop === 'clear') expect(client.getQueriesData({ queryKey: key })).toEqual([]);
  });
}

for (const stage of ['PUT', 'PATCH']) {
  test(`late ${stage} cannot restore cleared account queries`, async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const { result, client, writes, switchAccount } = await mount(async (method) => {
      if (method === stage) {
        started.resolve();
        await gate.promise;
      }
      return { enabled: true };
    });
    let done!: Promise<void>;
    await act(async () => {
      done = result.current.change(true);
      await started.promise;
    });
    await switchAccount();
    clearAccountQueries(client, 'A');
    await act(async () => {
      gate.resolve();
      await done;
    });
    expect(writes.at(-1)?.method).toBe(stage);
    expect(writes.at(-1)?.signal?.aborted).toBe(true);
    expect(result.current.settings.data).toMatchObject({ enabled: false, subscribed: false });
    expect(client.getQueriesData({ queryKey: key })).toEqual([]);
  });

  test(`${stage} failure leaves push unchecked and allows retry`, async () => {
    let failed = false;
    const { result, writes } = await mount(async (method) => {
      if (!failed && method === stage) {
        failed = true;
        throw new Error('conflict');
      }
      return { enabled: true };
    });
    await act(() => result.current.change(true));
    expect(writes.at(-1)?.method).toBe(stage);
    expect(result.current.checked).toBe(false);
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBeDefined();
    await act(() => result.current.change(true));
    await waitFor(() => expect(result.current.checked).toBe(true));
    expect(result.current.error).toBeUndefined();
  });
}

test('settings fetched with a different account cookie are rejected', async () => {
  const { result, writes } = await mount(undefined, 'B');
  expect(result.current.settings.isError).toBe(true);
  await result.current.change(true);
  expect(writes).toHaveLength(0);
});
