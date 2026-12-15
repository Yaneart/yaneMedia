import { expect, mock, test } from 'bun:test';
import type { PlayerSnapshot } from '@yaneart/yaneplayer';
import type { MediaSourceOption } from '../src/entities/media-source';
import {
  connectPlayback,
  roomPosition,
  sourceIssue,
  sameEpisode,
  type RoomPlayback,
} from '../src/features/rooms/playback';

const source = {
  provider: 'veoveo',
  sourceRef: 'private',
  url: 'https://local.test/stream',
  kind: 'mp4',
} as MediaSourceOption;
function setup() {
  const player = {
    play: mock(async () => {}),
    pause: mock(async () => {}),
    seek: mock(async (_position: number) => {}),
  };
  const send = mock(async (_command: Parameters<RoomPlayback['send']>[0]) => 4);
  const report = mock((_message: string) => {});
  const sync: RoomPlayback = {
    send,
    report,
    refresh: mock(() => {}),
    sampledAt: Date.now(),
    room: {
      id: 'room',
      owner: false,
      control: 'all',
      mediaRef: 'film',
      title: 'Film',
      episode: null,
      members: [],
      serverTime: 7000,
      playback: {
        version: 3,
        updatedAt: 5000,
        positionSeconds: 20,
        playing: true,
        timeline: { provider: 'veoveo', edition: 'default', durationSeconds: 120 },
      },
    },
  };
  const update = connectPlayback(player);
  const emit = (patch: Partial<PlayerSnapshot> = {}) =>
    update(sync, source, {
      intent: 'playing',
      playback: 'playing',
      positionSeconds: 22,
      durationSeconds: 120,
      playbackRate: 1,
      ...patch,
    } as PlayerSnapshot);
  return { sync, player, emit, send, report };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('clock uses server age and the local request midpoint, clamps at the end and freezes on pause', () => {
  const { sync } = setup();
  expect(roomPosition(sync, sync.sampledAt + 500)).toBe(22.5);
  expect(roomPosition(sync, sync.sampledAt + 200000)).toBe(120);
  sync.room.playback.playing = false;
  expect(roomPosition(sync, sync.sampledAt + 500)).toBe(20);
});

test('remote correction and buffering do not publish technical commands', async () => {
  const { emit, sync, player, send } = setup();
  emit({ intent: 'paused', playback: 'paused', positionSeconds: 0 });
  emit({ pending: { type: 'seek', commandId: 5 } });
  await settle();
  emit();
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(player.seek).toHaveBeenCalledTimes(1);
  emit({ playback: 'buffering', intent: 'paused' });
  emit({ playback: 'paused', intent: 'playing' });
  emit({ positionSeconds: 10 });
  await settle();
  expect(player.seek).toHaveBeenCalledTimes(2);
  sync.room.playback = { ...sync.room.playback, version: 2, playing: false };
  emit();
  expect(player.pause).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('only user commands include a version and timeline, without private source or settings', async () => {
  const { emit, sync, send, player } = setup();
  emit();
  emit({ volume: 0.1 });
  emit({ pending: { type: 'seek', commandId: 1 } });
  emit({ positionSeconds: 53 });
  expect(send).toHaveBeenCalledWith({
    action: 'seek',
    positionSeconds: 53,
    version: 3,
    ...sync.room.playback.timeline,
  });
  await settle();
  sync.room.playback.version = 4;
  sync.room.control = 'owner';
  emit({ intent: 'paused', playback: 'paused' });
  expect(send).toHaveBeenCalledTimes(1);
  expect(player.play).toHaveBeenCalledTimes(1);
});

test('rejects different edits and time scales, separates direct and embedded VeoVeo', () => {
  const { emit, sync, send, report, player } = setup();
  emit({ durationSeconds: 180, positionSeconds: 0 });
  sync.room.playback.timeline!.edition = 'different';
  emit({ positionSeconds: 0 });
  expect(report).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  expect(player.seek).not.toHaveBeenCalled();
  expect(sourceIssue(source, false, false)).toBe('');
  expect(sourceIssue({ ...source, kind: 'hls' }, false, false)).toBe('');
  expect(sourceIssue({ ...source, kind: 'embed' }, false, false)).toContain('Встроенный');
  expect(sourceIssue(source, true, false)).toContain('yaneCompanion');
  expect(sourceIssue(source, false, true)).toContain('Home');
  expect(
    sameEpisode({ seasonNumber: 1, episodeNumber: 2 }, { seasonNumber: 2, episodeNumber: 2 }),
  ).toBe(false);
});
