import { expect, test } from 'bun:test';
import { matchPath } from 'react-router';
import { createMediaPath, routePaths } from '../src/shared/routing/routes';
import { roomPath } from '../src/features/rooms/useRooms';

test('room links retain the case-sensitive code when the media slug resolves', () => {
  const code = 'K7mX9pQa';
  const path = roomPath({ mediaRef: 'imdb:tt0126029', code, episode: null });
  const params = matchPath(routePaths.room, path)?.params;
  expect(params?.roomCode).toBe(code);
  expect(createMediaPath('shrek', params?.roomCode)).toBe('/media/shrek/room/K7mX9pQa');
  expect(createMediaPath('shrek')).toBe('/media/shrek');
});

test('room links preserve episode and season zero', () => {
  expect(
    roomPath({
      mediaRef: 'series',
      code: 'A_-b1234',
      episode: { seasonNumber: 0, episodeNumber: 2 },
    }),
  ).toBe('/media/series/room/A_-b1234?episode=2&season=0');
});
