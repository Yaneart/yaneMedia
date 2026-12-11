import { expect, test } from 'bun:test';
import { getPlayerBackdropUrl } from '../src/entities/media/model/playerBackdrop';
import { getStoredBackdropUrl } from '../src/entities/media/model/storedBackdrop';

test('selects native TMDB backdrops for the player and retains full size past 1280 px', () => {
  const url = 'https://image.tmdb.org/t/p/original/backdrop.jpg';
  expect(getPlayerBackdropUrl({ url }, 280)).toBe(url.replace('original', 'w300'));
  expect(getPlayerBackdropUrl({ url }, 640)).toBe(url.replace('original', 'w780'));
  expect(getPlayerBackdropUrl({ url }, 1068)).toBe(url.replace('original', 'w1280'));
  expect(getPlayerBackdropUrl({ url }, 1600)).toBe(url);
  expect(getPlayerBackdropUrl({ url, width: 1000 }, 1068)).toBe(url);
});

test('selects a versioned derivative only when smaller than the local original', () => {
  const url = `/api/v1/media/assets/backdrop/${'a'.repeat(64)}.webp`;
  expect(getPlayerBackdropUrl({ url, width: 3840 }, 356)).toBe(`${url}/player-v1/640`);
  expect(getPlayerBackdropUrl({ url, width: 3840 }, 1600)).toBe(`${url}/player-v1/1920`);
  expect(getPlayerBackdropUrl({ url, width: 1920 }, 1600)).toBe(url);
});

test('selects hero sizes only for artwork served from storage', () => {
  const path = `/api/v1/media/assets/backdrop/${'a'.repeat(64)}.webp`;
  const url = `https://example.test${path}`;
  const artwork = { url, width: 3840 };
  expect(getStoredBackdropUrl(artwork, 390 * 3)).toBe(`${url}/player-v1/1280`);
  expect(getStoredBackdropUrl(artwork, 1440)).toBe(`${url}/player-v1/1920`);
  expect(getStoredBackdropUrl(artwork, 2560)).toBe(`${url}/player-v1/2560`);
  expect(getStoredBackdropUrl(artwork, 2880)).toBe(url);

  const external = 'https://image.tmdb.org/t/p/original/backdrop.jpg';
  const proxy = `https://example.test/api/v1/media/artwork/external?url=${external}`;
  expect(getStoredBackdropUrl({ url: external }, 1170)).toBe(external);
  expect(getStoredBackdropUrl({ url: proxy }, 1170)).toBe(proxy);
});

test('preserves the artwork proxy origin and selects the right endpoint for each provider', () => {
  const path = '/api/v1/media/artwork/external';
  const wrap = (url: string) => `${path}?${new URLSearchParams({ url })}`;
  const tmdb = 'https://image.tmdb.org/t/p/original/backdrop.jpg';
  const external = 'https://images.metahub.space/background/original/example.jpg';

  expect(getPlayerBackdropUrl({ url: wrap(tmdb) }, 1068)).toBe(
    wrap(tmdb.replace('original', 'w1280')),
  );
  expect(getPlayerBackdropUrl({ url: `https://example.test${wrap(external)}` }, 1600)).toBe(
    `https://example.test${wrap(external).replace('/external?', '/backdrop?')}&width=1920`,
  );
  expect(getPlayerBackdropUrl({ url: external }, 1068)).toBe(external);
});

test('selects a dedicated hero size below the original dimensions', () => {
  const url = `/api/v1/media/assets/backdrop/${'a'.repeat(64)}.webp`;
  const artwork = { url, width: 3840 };
  expect(getStoredBackdropUrl(artwork, 854, 'hero')).toBe(`${url}/hero-v1/960`);
  expect(getStoredBackdropUrl(artwork, 1920, 'hero')).toBe(`${url}/hero-v1/1920`);
  expect(getStoredBackdropUrl(artwork, 2667, 'hero')).toBe(`${url}/hero-v1/2880`);
  expect(getStoredBackdropUrl(artwork, 2881, 'hero')).toBe(url);
  expect(getStoredBackdropUrl({ ...artwork, width: 960 }, 854, 'hero')).toBe(url);
});
