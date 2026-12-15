import type { PlayerSnapshot, YanePlayerElement } from '@yaneart/yaneplayer';
import type { MediaSourceOption } from '@/entities/media-source';
import type { Room, Timeline } from './useRooms';

export type RoomPlayback = {
  room: Room;
  sampledAt: number;
  send: (
    command: Timeline & {
      action: 'play' | 'pause' | 'seek' | 'timeline';
      version: number;
      positionSeconds?: number;
    },
  ) => Promise<number>;
  refresh: () => void;
  report: (message: string) => void;
};

export function sameEpisode(a: Room['episode'], b: Room['episode']) {
  return (
    a?.episodeNumber === b?.episodeNumber &&
    a?.seasonNumber === b?.seasonNumber &&
    (a?.absoluteEpisodeNumber == null ||
      b?.absoluteEpisodeNumber == null ||
      a.absoluteEpisodeNumber === b.absoluteEpisodeNumber)
  );
}

export function roomPosition(
  { room: { playback, serverTime }, sampledAt }: RoomPlayback,
  now = Date.now(),
) {
  const elapsed = playback.playing
    ? Math.max(0, serverTime - playback.updatedAt + now - sampledAt) / 1000
    : 0;
  return Math.min(
    playback.timeline?.durationSeconds ?? Infinity,
    playback.positionSeconds + elapsed,
  );
}

export function sourceIssue(
  source: MediaSourceOption | undefined,
  local: boolean,
  torrent: boolean,
) {
  if (local) return 'yaneCompanion использует локальный файл. Версию видео нельзя сверить.';
  if (torrent) return 'У торрента Home отдельная шкала файла. Версию видео нельзя сверить.';
  if (source?.kind === 'embed') return 'Встроенный плеер не передаёт позицию и команды.';
  if (!source || (source.kind !== 'hls' && source.kind !== 'mp4'))
    return 'Прямой поток недоступен.';
  return '';
}

export function edition({ translation }: MediaSourceOption) {
  return translation
    ? [translation.title, translation.type, translation.language, translation.team].join('|')
    : 'default';
}

// Only stable content snapshots reach this bridge. Commands from the player
// are observed separately from corrections made by the room.
export function connectPlayback(player: Pick<YanePlayerElement, 'play' | 'pause' | 'seek'>) {
  let identity = '';
  let version = -1;
  let previousIntent: PlayerSnapshot['intent'] | undefined;
  let seeking = false;
  let applying = false;
  let sending = false;
  let retryAt = 0;

  return function update(sync: RoomPlayback, source: MediaSourceOption, snapshot: PlayerSnapshot) {
    const { room, refresh, report } = sync;
    const state = room.playback;
    const { intent, playback, pending, durationSeconds, positionSeconds } = snapshot;
    if (applying || snapshot.navigation?.pending) return;
    if (pending?.type === 'seek') seeking = true;
    if (
      pending ||
      !['playing', 'paused', 'ready', 'ended'].includes(playback) ||
      positionSeconds === null
    )
      return;
    if (!durationSeconds || !Number.isFinite(durationSeconds)) {
      report('Нет фиксированной длительности. Выберите другой MP4 или HLS.');
      return;
    }
    const key = JSON.stringify([room.id, source.sourceRef, snapshot.source]);
    if (identity !== key) {
      identity = key;
      version = -1;
      previousIntent = undefined;
      seeking = false;
      retryAt = 0;
    }
    const timeline: Timeline = {
      provider: source.provider,
      edition: edition(source),
      durationSeconds,
    };
    const expected = state.timeline;
    if (
      expected &&
      (expected.provider !== timeline.provider ||
        expected.edition !== timeline.edition ||
        Math.abs(durationSeconds - expected.durationSeconds) > 1)
    ) {
      report(
        'Версия или длительность видео отличается. Выберите тот же перевод и источник MP4 или HLS (' +
          expected.provider +
          ').',
      );
      return;
    }
    if (sending || state.version < version || Date.now() < retryAt) return;
    if (snapshot.playbackRate !== 1) {
      report('Для совместного просмотра установите скорость 1×.');
      return;
    }
    const canControl = room.owner || room.control === 'all';
    const ended = playback === 'ended';
    const playing = intent === 'playing' && !ended;
    const changed = previousIntent !== undefined && intent !== previousIntent;
    const seek = seeking;
    seeking = false;
    previousIntent = intent;

    if (!expected && !room.owner) {
      report('Ждём запуска прямого потока у владельца.');
      return;
    }

    const initial = !expected && state.version === 0;
    const target = Math.min(durationSeconds, roomPosition(sync));
    const atEnd = target >= durationSeconds;
    const shouldPlay = state.playing && !atEnd;
    const local = version === state.version && canControl && (changed || seek);
    if (local || !expected) {
      sending = true;
      const action =
        !initial && !expected
          ? 'timeline'
          : initial || changed
            ? playing
              ? 'play'
              : 'pause'
            : 'seek';
      void sync
        .send({
          ...timeline,
          action,
          version: state.version,
          ...(action !== 'timeline' && {
            positionSeconds: Math.min(durationSeconds, Math.max(0, positionSeconds)),
          }),
        })
        .then((accepted) => {
          if (identity === key) version = Math.max(version, accepted);
          report('');
        })
        .catch(() => {
          retryAt = Date.now() + 1000;
          report('Не удалось отправить команду. Обновляем состояние комнаты…');
        })
        .finally(() => {
          sending = false;
          refresh();
        });
      return;
    }
    const drift = Math.abs(positionSeconds - target);
    const reposition = drift > (version === state.version && !seek && playing ? 0.9 : 0.12);
    version = state.version;
    report('');
    if (!reposition && playing === shouldPlay) return;
    applying = true;
    void (async () => {
      if (!shouldPlay && playing) await player.pause();
      if (reposition) await player.seek(target);
      if (shouldPlay && !playing) await player.play();
      previousIntent = shouldPlay ? 'playing' : 'paused';
    })()
      .catch(() => {
        retryAt = Date.now() + 2000;
        previousIntent = undefined;
        report('Нажмите «Смотреть», чтобы продолжить синхронизацию.');
      })
      .finally(() => {
        applying = false;
      });
  };
}
