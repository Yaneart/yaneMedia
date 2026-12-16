import { expect, mock, test } from 'bun:test';
import type { PlayerSnapshot } from '@yaneart/yaneplayer';
import type { MediaSourceOption } from '../src/entities/media-source';
import {
  connectPlayback,
  aniBinding,
  torrentBinding,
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
function setup(input = source) {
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
      generation: 0,
      wait: false,
      waitingFor: [],
      statuses: {},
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
    update(sync, input, {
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
  expect(sourceIssue(source, false)).toBe('');
  expect(sourceIssue({ ...source, kind: 'hls' }, false)).toBe('');
  expect(sourceIssue({ ...source, kind: 'embed' }, false)).toContain('Встроенный');
  expect(sourceIssue(source, true)).toContain('yaneCompanion');
  expect(
    sameEpisode({ seasonNumber: 1, episodeNumber: 2 }, { seasonNumber: 2, episodeNumber: 2 }),
  ).toBe(false);
});

test('Companion sessions match the same original index including skipped files, never a session or duration', async () => {
  const hash = 'a'.repeat(40);
  const file = { fileIndex: 3, sizeBytes: 10000 };
  const binding = torrentBinding(hash, file)!;
  expect(binding).toBe('torrent:' + hash + ':3:10000');
  expect(torrentBinding(undefined, file)).toBeUndefined();
  expect(torrentBinding(hash, { sizeBytes: 10000 })).toBeUndefined();
  expect(torrentBinding(hash + '?tr=private', file)).toBeUndefined();
  const input = {
    ...source,
    provider: 'torrent',
    kind: 'hls' as const,
    sourceRef: 'local:private',
  };
  const { sync, emit, send, player, report } = setup(input);
  sync.room.binding = binding;
  sync.room.playback.timeline = { provider: 'torrent', edition: binding, durationSeconds: 120 };
  for (const wrong of [
    torrentBinding('b'.repeat(40), file),
    torrentBinding(hash, { ...file, fileIndex: 2 }),
    torrentBinding(hash, { ...file, sizeBytes: 9999 }),
  ]) {
    sync.binding = wrong;
    emit({ positionSeconds: 0 });
  }
  expect(report).toHaveBeenCalledTimes(3);
  expect(player.seek).not.toHaveBeenCalled();
  sync.binding = binding;
  emit();
  emit({ pending: { type: 'seek', commandId: 3 } });
  input.sourceRef = 'local:new-generation';
  emit({ positionSeconds: 98 });
  await settle();
  expect(send).toHaveBeenCalledWith({
    action: 'seek',
    positionSeconds: 98,
    version: 3,
    ...sync.room.playback.timeline,
  });
  expect(send).toHaveBeenCalledTimes(1);
});

test('AniLiberty binds release and episode UUID across qualities without publishing a technical seek', () => {
  const reference =
    'stream:aniliberty-streaming:aniliberty-streaming:10308:a2ebd9c9-afba-4f13-92c4-fe931656e945:';
  const input = {
    ...source,
    provider: 'aniliberty-streaming',
    kind: 'hls' as const,
    sourceRef: reference + '720',
  };
  const { sync, emit, send, report } = setup(input);
  const binding = aniBinding(input)!;
  expect(binding).toBe('ani:10308:a2ebd9c9-afba-4f13-92c4-fe931656e945');
  sync.room.binding = binding;
  sync.room.playback.timeline = {
    provider: input.provider,
    edition: binding,
    durationSeconds: 120,
  };
  emit();
  input.sourceRef = reference + '1080';
  emit();
  expect(report.mock.calls.at(-1)?.[0]).toBe('');
  input.sourceRef = reference.replace('10308', '10309') + '720';
  emit();
  expect(report.mock.calls.at(-1)?.[0]).toContain('не совпадает');
  input.sourceRef = reference.replace('e945', 'e946') + '720';
  emit();
  expect(report.mock.calls.at(-1)?.[0]).toContain('не совпадает');
  expect(send).not.toHaveBeenCalled();
});

test('AniLiberty guest waits for the owner timeline after a gap and ignores the previous episode', async () => {
  const input = {
    ...source,
    provider: 'aniliberty-streaming',
    kind: 'hls' as const,
    sourceRef:
      'stream:aniliberty-streaming:aniliberty-streaming:9542:00000000-0000-4000-8000-000000000013:720',
  };
  const { sync, emit, player, send, report } = setup(input);
  const { room } = sync;
  room.episode = { seasonNumber: 2, episodeNumber: 1, absoluteEpisodeNumber: 13 };
  room.binding = aniBinding(input)!;
  room.playback.timeline = {
    provider: input.provider,
    edition: room.binding,
    durationSeconds: 120,
  };
  emit();

  const special = { seasonNumber: 0, episodeNumber: 3, absoluteEpisodeNumber: 17 };
  expect(sameEpisode(room.episode, special)).toBe(false);
  expect(sameEpisode(special, { ...special, absoluteEpisodeNumber: 16 })).toBe(false);
  room.episode = special;
  room.binding = room.binding.replace(/13$/, '17');
  room.playback = { version: 4, updatedAt: 7000, positionSeconds: 0, playing: false };
  emit();
  expect(report.mock.calls.at(-1)?.[0]).toContain('не совпадает');
  input.sourceRef = input.sourceRef.replace('13:720', '17:480');
  emit();
  expect(report.mock.calls.at(-1)?.[0]).toContain('Ждём запуска');
  expect(player.pause).not.toHaveBeenCalled();
  expect(player.seek).not.toHaveBeenCalled();

  room.playback.version++;
  room.playback.timeline = {
    provider: input.provider,
    edition: room.binding,
    durationSeconds: 120,
  };
  emit();
  await settle();
  expect(player.pause).toHaveBeenCalledTimes(1);
  expect(player.seek).toHaveBeenCalledWith(0);
  expect(send).not.toHaveBeenCalled();
});

test('a superseded remote seek cannot resume playback after a newer pause', async () => {
  const { sync, emit, player, send } = setup();
  let finish!: () => void;
  player.seek.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  emit({ intent: 'paused', playback: 'paused', positionSeconds: 0 });
  sync.room.playback = { ...sync.room.playback, version: 4, playing: false };
  emit({ intent: 'paused', playback: 'paused', positionSeconds: 0 });
  finish();
  await settle();
  emit({ intent: 'paused', playback: 'paused', positionSeconds: 20 });
  expect(player.play).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('blocked autoplay needs one explicit gesture and never publishes a room play', async () => {
  const { sync, player, emit, send } = setup();
  let start: (() => void) | undefined;
  sync.requestStart = (play) => {
    start = play;
  };
  player.play.mockRejectedValueOnce(new Error('NotAllowedError'));
  const paused = { intent: 'paused', playback: 'paused' } as const;
  emit(paused);
  await settle();
  emit(paused);
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(start).toBeFunction();
  start?.();
  await settle();
  expect(start).toBeUndefined();
  emit();
  expect(player.play).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

test('technical pause and recovery report readiness without echoing commands', async () => {
  const { sync, emit, send, player } = setup();
  const status = mock((_value: string) => {});
  sync.status = status;
  emit();
  emit({ playback: 'buffering' });
  expect(status).toHaveBeenLastCalledWith('loading');
  sync.room.playback = { ...sync.room.playback, version: 4, playing: false, positionSeconds: 22 };
  emit();
  await settle();
  expect(player.pause).toHaveBeenCalledTimes(1);
  const paused = { intent: 'paused', playback: 'paused' } as const;
  emit(paused);
  expect(status).toHaveBeenLastCalledWith('ready');
  sync.room.playback = { ...sync.room.playback, version: 5, playing: true, updatedAt: 7000 };
  emit(paused);
  await settle();
  emit();
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenLastCalledWith('watching');
  expect(send).not.toHaveBeenCalled();
});

test('a guest waits for the owner before the first timeline in wait mode', async () => {
  const { sync, emit, player, send } = setup();
  sync.room.wait = true;
  sync.room.playback = { playing: false, version: 0, positionSeconds: 0, updatedAt: 7000 };
  emit();
  await settle();
  emit({ playback: 'paused', intent: 'paused' });
  expect(player.pause).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});
