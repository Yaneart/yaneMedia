import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const origin = 'https://yanemedia.test';

function loadWorker(
  navigator: { userAgent: string; userAgentData?: { platform: string } } = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0.0.0 Mobile Safari/537.36',
  },
) {
  const handlers = new Map<string, (event: object) => void>();
  const displayed: unknown[][] = [];
  const opened: string[] = [];
  runInNewContext(readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8'), {
    URL,
    self: {
      navigator,
      location: { origin },
      addEventListener: (type: string, handler: (event: object) => void) =>
        handlers.set(type, handler),
      registration: { showNotification: async (...args: unknown[]) => displayed.push(args) },
      clients: { matchAll: async () => [], openWindow: async (url: string) => opened.push(url) },
    },
  });
  return { handlers, displayed, opened };
}

test('the worker shows a tagged push and clicking it opens the matching yaneMedia page', async () => {
  const { handlers, displayed, opened } = loadWorker();
  const path = '/media/example';
  const title = 'Разделение';
  const body = 'Завтра выйдет 3-я серия 2-го сезона';
  const tag = 'release-id';
  const image =
    '/api/v1/media/artwork/external?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw780%2Fcover.jpg';
  const pending: Promise<unknown>[] = [];
  const waitUntil = (work: Promise<unknown>) => pending.push(work);
  handlers.get('push')?.({ data: { json: () => ({ tag, title, body, path, image }) }, waitUntil });
  expect(displayed).toEqual([
    [
      title,
      {
        body,
        icon: '/notification-icon.png',
        badge: '/notification-badge.png',
        tag,
        image: origin + image,
        data: { url: origin + path },
      },
    ],
  ]);
  handlers.get('notificationclick')?.({
    notification: { close() {}, data: { url: origin + path } },
    waitUntil,
  });
  await Promise.all(pending);
  expect(opened).toEqual([origin + path]);
});

test('Windows notifications keep their title, text, icon and target without artwork', () => {
  for (const navigator of [
    { userAgent: 'Mozilla/5.0', userAgentData: { platform: 'Windows' } },
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/145.0' },
  ]) {
    const { handlers, displayed } = loadWorker(navigator);
    const path = '/media/clinic';
    const title = 'Клиника';
    const body = 'Завтра выйдет 10-я серия 2-го сезона';
    handlers.get('push')?.({
      data: {
        json: () => ({
          tag: 'episode',
          path,
          title,
          body,
          image: 'https://image.tmdb.org/t/p/w780/cover.jpg',
        }),
      },
      waitUntil() {},
    });
    expect(displayed).toEqual([
      [
        title,
        {
          body,
          icon: '/notification-icon.png',
          badge: '/notification-badge.png',
          tag: 'episode',
          data: { url: origin + path },
        },
      ],
    ]);
  }
});

test('the worker displays earlier payloads and ignores unusable artwork', () => {
  const { handlers, displayed } = loadWorker();
  handlers.get('push')?.({
    data: {
      json: () => ({
        tag: 'id',
        body: 'Завтра выйдет новая серия',
        path: '/media/example',
        image: 'http://elsewhere.test/art.jpg',
      }),
    },
    waitUntil() {},
  });
  expect(displayed).toEqual([
    [
      'yaneMedia',
      {
        body: 'Завтра выйдет новая серия',
        icon: '/notification-icon.png',
        badge: '/notification-badge.png',
        tag: 'id',
        data: { url: origin + '/media/example' },
      },
    ],
  ]);
});

test('the worker discards cross-origin destinations', () => {
  const { handlers, displayed, opened } = loadWorker();
  const waitUntil = () => {
    throw new Error('Unexpected notification');
  };
  handlers.get('push')?.({
    data: { json: () => ({ tag: 'id', body: 'test', path: '//other.test' }) },
    waitUntil,
  });
  handlers.get('notificationclick')?.({
    notification: { close() {}, data: { url: 'https://other.test/media/title' } },
    waitUntil,
  });
  expect(displayed).toEqual([]);
  expect(opened).toEqual([]);
});
