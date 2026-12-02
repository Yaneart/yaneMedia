import { expect, test } from 'bun:test';
import { getPlayerBackdropUrl } from '../src/entities/media/model/playerBackdrop';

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
