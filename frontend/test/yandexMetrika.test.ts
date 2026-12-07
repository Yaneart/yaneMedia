import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { getAnalyticsPath } from '../src/app/router/routeAnalytics';

const envKey = 'VITE_YANDEX_METRIKA_ID';
const previousId = process.env[envKey];
process.env[envKey] = '12345';
const metrika = await import('../src/shared/lib/yandexMetrika');
if (previousId === undefined) delete process.env[envKey];
else process.env[envKey] = previousId;

GlobalRegistrator.register({
  url: 'https://yanemedia.example/search?q=private&token=secret',
  settings: { handleDisabledFileLoadingAsSuccess: true },
});
afterAll(() => GlobalRegistrator.unregister());

test('uses public catalogue paths and limited campaign tags', () => {
  expect(getAnalyticsPath('/MOVIES/')).toBe('/movies');
  expect(getAnalyticsPath('/media/example-title')).toBe('/media/example-title');
  for (const path of [
    '/login',
    '/reset-password',
    '/history',
    '/admin',
    '/u/example',
    '/media/%40example',
  ]) {
    expect(getAnalyticsPath(path)).toBeNull();
  }
  expect(
    metrika.campaignFrom('?q=private&utm_source=telegram&utm_campaign=hello%40mail.test'),
  ).toBe('?utm_source=telegram');
  expect(
    metrika.externalReferrer('https://example.org/page?q=private#secret', window.location.origin),
  ).toBe('https://example.org');
});

test('starts with a sanitized view, scopes goal events to a media view and stops on private routes', () => {
  const ym = mock();
  Object.assign(window, { ym });
  const opts = {
    url: 'https://yanemedia.example/search?utm_source=telegram',
    referrer: 'https://example.org',
  };
  metrika.syncMetrikaPage(null, '?utm_source=telegram', 'https://example.org');
  expect(document.querySelector('script')).toBeNull();
  metrika.syncMetrikaPage('/search');
  metrika.syncMetrikaPage('/search');
  metrika.reportPlaybackStart();
  expect(ym.mock.calls).toEqual([
    [
      12345,
      'init',
      expect.objectContaining({ ...opts, webvisor: false, clickmap: false, trackLinks: false }),
    ],
  ]);

  history.pushState(null, '', '/media/example-title?episode=1');
  metrika.syncMetrikaPage('/media/example-title');
  metrika.reportPlaybackStart();
  metrika.reportPlaybackStart();
  metrika.syncMetrikaPage(null);
  metrika.reportPlaybackStart();
  expect(ym.mock.calls.slice(1)).toEqual([
    [12345, 'hit', 'https://yanemedia.example/media/example-title', { referer: '/search' }],
    [12345, 'reachGoal', 'playback_start'],
    [12345, 'destruct'],
  ]);
});
