import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { accountQueryKey } from '@/entities/auth';
import { apiRequest } from '@/shared/api';

type PushSettings = {
  accountKey: string;
  sessionKey: string;
  enabled: boolean;
  subscribed: boolean;
  publicKey: string | null;
};
type PushDevice = {
  registration: ServiceWorkerRegistration;
  subscription: PushSubscription | null;
};
const settingsPath = '/push-notifications/settings';

function getPushSupport() {
  if (typeof window === 'undefined' || !window.isSecureContext) return 'unsupported';
  const appleMobile =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  if (appleMobile && !standalone) return 'install';
  return 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator
    ? 'supported'
    : 'unsupported';
}

function write<T>(path: string, method: 'PATCH' | 'PUT', data: object, signal: AbortSignal) {
  return apiRequest<T>(path, {
    method,
    signal,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify(data),
  });
}

function matchesKey(subscription: PushSubscription, publicKey: string) {
  const key = subscription.options.applicationServerKey;
  return (
    !key ||
    String.fromCharCode(...new Uint8Array(key)) ===
      atob(publicKey.replaceAll('-', '+').replaceAll('_', '/'))
  );
}

export function usePushNotifications(accountKey: string) {
  const queryClient = useQueryClient();
  const queryKey = [...accountQueryKey, accountKey, 'push-notification-settings'];
  const deviceKey = [...queryKey, 'device'];
  const support = getPushSupport();
  const permission = support === 'supported' ? Notification.permission : null;
  const changing = useRef<AbortController | null>(null);
  const [pendingSession, setPendingSession] = useState<string>();
  const [error, setError] = useState<string>();
  const settings = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const data = await apiRequest<PushSettings>(settingsPath, { credentials: 'include', signal });
      if (data.accountKey !== accountKey || !data.sessionKey)
        throw new Error('Push session changed');
      return data;
    },
    enabled: Boolean(accountKey),
    staleTime: 30_000,
    retry: false,
  });
  const publicKey = settings.data?.publicKey;
  useLayoutEffect(
    () => () => {
      changing.current?.abort();
      changing.current = null;
    },
    [accountKey, settings.data?.sessionKey],
  );
  const device = useQuery({
    queryKey: deviceKey,
    enabled: Boolean(publicKey) && support === 'supported',
    queryFn: async (): Promise<PushDevice> => {
      const existing = await navigator.serviceWorker.getRegistration('/');
      if (!existing?.active) await navigator.serviceWorker.register('/push-sw.js');
      const registration = existing?.active ? existing : await navigator.serviceWorker.ready;
      return { registration, subscription: await registration.pushManager.getSubscription() };
    },
    retry: false,
  });

  const subscribed = Boolean(
    publicKey &&
    device.data?.subscription &&
    matchesKey(device.data.subscription, publicKey) &&
    settings.data?.subscribed,
  );
  const checked = settings.data?.enabled === true && permission === 'granted' && subscribed;
  const blocked = 'Уведомления заблокированы. Разрешите их в настройках сайта в браузере.';

  async function change(enabled: boolean) {
    if (changing.current || !settings.data || !publicKey) return;
    setError(undefined);
    if (enabled && support !== 'supported') {
      setError(
        support === 'install'
          ? 'Добавьте yaneMedia на экран «Домой» и откройте его оттуда.'
          : 'На этом устройстве push-уведомления недоступны.',
      );
      return;
    }
    if (enabled && Notification.permission === 'denied') {
      setError(blocked);
      return;
    }
    if (enabled && !device.data) {
      void device.refetch();
      return;
    }

    const { sessionKey } = settings.data;
    const operation = new AbortController();
    const { signal } = operation;
    const current = () =>
      !signal.aborted &&
      queryClient.getQueryData<PushSettings>(queryKey)?.sessionKey === sessionKey;
    if (!current()) return;
    changing.current = operation;
    setPendingSession(sessionKey);
    try {
      if (enabled && !subscribed && device.data) {
        const { registration } = device.data;
        let { subscription } = device.data;
        if (subscription && !matchesKey(subscription, publicKey)) {
          await subscription.unsubscribe();
          if (!current()) return;
          subscription = null;
        }
        // Invoke the browser's subscription prompt within the checkbox gesture.
        subscription ??= await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: publicKey,
        });
        if (!current()) return;
        const { endpoint, keys } = subscription.toJSON();
        await write<void>(
          '/push-notifications/subscription',
          'PUT',
          {
            sessionKey,
            endpoint,
            auth: keys?.auth,
            p256dh: keys?.p256dh,
          },
          signal,
        );
        if (!current()) return;
        queryClient.setQueryData<PushDevice>(deviceKey, { registration, subscription });
        queryClient.setQueryData<PushSettings>(
          queryKey,
          (previous) => previous && { ...previous, subscribed: true },
        );
      }
      if (settings.data.enabled !== enabled) {
        const saved = await write<{ enabled: boolean }>(
          settingsPath,
          'PATCH',
          { enabled, sessionKey },
          signal,
        );
        if (!current()) return;
        queryClient.setQueryData<PushSettings>(
          queryKey,
          (previous) => previous && { ...previous, ...saved },
        );
      }
    } catch (failure) {
      if (!current()) return;
      if (enabled && Notification.permission === 'denied') setError(blocked);
      else if (!(
        failure instanceof DOMException &&
        failure.name === 'NotAllowedError' &&
        Notification.permission === 'default'
      )) {
        setError('Не удалось сохранить настройку. Попробуйте ещё раз.');
      }
    } finally {
      if (changing.current === operation) {
        changing.current = null;
        if (current()) setPendingSession(undefined);
      }
    }
  }

  return {
    settings,
    checked,
    change,
    pending:
      (pendingSession !== undefined && pendingSession === settings.data?.sessionKey) ||
      (support === 'supported' && device.isFetching && !device.data),
    error:
      error ??
      (device.isError && !device.data
        ? 'Не удалось подготовить push-уведомления. Попробуйте ещё раз.'
        : undefined),
  };
}
