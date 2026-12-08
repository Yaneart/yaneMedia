self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    return;
  }
  if (
    typeof payload?.body !== 'string' ||
    typeof payload.path !== 'string' ||
    !payload.path.startsWith('/') ||
    typeof payload.tag !== 'string'
  )
    return;
  const target = new URL(payload.path, self.location.origin);
  if (target.origin !== self.location.origin) return;
  const title =
    typeof payload.title === 'string' && payload.title.trim() ? payload.title : 'yaneMedia';
  const windows =
    self.navigator.userAgentData?.platform === 'Windows' ||
    /\bWindows NT\b/.test(self.navigator.userAgent);
  let image;
  if (!windows && typeof payload.image === 'string') {
    try {
      const url = new URL(payload.image, self.location.origin);
      if (
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' && url.origin === self.location.origin))
      ) {
        image = url.href;
      }
    } catch {
      // Artwork is optional. The title and episode still explain the reminder.
    }
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body,
      icon: '/notification-icon.png',
      badge: '/notification-badge.png',
      ...(image ? { image } : {}),
      tag: payload.tag,
      data: { url: target.href },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  if (typeof url !== 'string' || !url.startsWith(`${self.location.origin}/`)) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((client) => client.url === url);
      if (existing) return existing.focus();
      return self.clients.openWindow(url);
    })(),
  );
});
