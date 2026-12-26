import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { MediaSourceOption } from '../src/entities/media-source';
import type { RoomPlayback } from '../src/features/rooms/playback';

GlobalRegistrator.register();
const { cleanup, renderHook } = await import('@testing-library/react');
const { useRoomStart } = await import('../src/features/rooms/useRoomStart');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test('guest loads the matching direct stream once on Play, including a room waiting for viewers', () => {
  const start = mock((_source: MediaSourceOption) => {});
  const source: MediaSourceOption = {
    sourceRef: 'file',
    provider: 'test',
    kind: 'mp4',
    label: 'test',
    url: 'https://local.test/file',
    availability: 'available',
    browserSupported: true,
  };
  const playback = {
    playing: false,
    version: 1,
    positionSeconds: 0,
    updatedAt: 0,
    timeline: { provider: 'test', edition: 'default', durationSeconds: 120 },
  };
  const sync = {
    room: { id: 'r', generation: 0, owner: false, waitingFor: [], serverTime: 0, playback },
    sampledAt: Date.now(),
  } as unknown as RoomPlayback;
  const view = renderHook(() => useRoomStart(sync, source, start));
  expect(start).not.toHaveBeenCalled();
  playback.playing = true;
  view.rerender();
  view.rerender();
  expect(start).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith(source);
  playback.version++;
  playback.playing = false;
  sync.room.waitingFor = ['guest'];
  sync.room.owner = true;
  view.rerender();
  sync.room.owner = false;
  source.provider = 'torrent';
  view.rerender();
  source.provider = 'test';
  source.kind = 'embed';
  view.rerender();
  source.kind = 'hls';
  playback.timeline.edition = 'other';
  view.rerender();
  expect(view.result.current).toContain('перевод');
  expect(start).toHaveBeenCalledTimes(1);
  playback.timeline.edition = 'default';
  view.rerender();
  expect(start).toHaveBeenCalledTimes(2);
});
