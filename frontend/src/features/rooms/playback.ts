import type { PlayerSnapshot, YanePlayerElement } from '@yaneart/yaneplayer';
import type { MediaSourceOption } from '@/entities/media-source';
import type { Room, Timeline, ViewerStatus } from './useRooms';

export type RoomPlayback = {
  room: Room;
  binding?: string;
  sampledAt: number;
  send: (
    command: Timeline & {
      action: 'play' | 'pause' | 'seek' | 'timeline';
      version: number;
      positionSeconds?: number;
    },
  ) => Promise<number>;
  refresh: () => void;
  status?: (value: ViewerStatus) => void;
  requestStart?: (play?: () => void) => void;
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
  { room: { playback, serverTime }, sampledAt }: Pick<RoomPlayback, 'room' | 'sampledAt'>,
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

export function torrentBinding(
  hash: string | undefined,
  file?: { fileIndex?: number; sizeBytes: number },
) {
  if (
    !hash ||
    !/^[a-f0-9]{40}$/.test(hash) ||
    !file?.fileIndex ||
    !Number.isSafeInteger(file.fileIndex) ||
    file.fileIndex < 1 ||
    !Number.isSafeInteger(file.sizeBytes) ||
    file.sizeBytes <= 0
  )
    return;
  return ['torrent', hash, file.fileIndex, file.sizeBytes].join(':');
}

export function aniBinding(source?: MediaSourceOption) {
  if (source?.provider !== 'aniliberty-streaming' || source.kind !== 'hls') return;
  const match =
    /^stream:aniliberty-streaming:aniliberty-streaming:([1-9]\d*):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):(?:480|720|1080)$/i.exec(
      source.sourceRef,
    );
  if (match) return 'ani:' + match[1] + ':' + match[2].toLowerCase();
}

export function sourceIssue(
  source: MediaSourceOption | undefined,
  local: boolean,
  binding?: string,
) {
  if (binding && source?.provider === 'torrent') return '';
  if (local) return 'Выберите файл или обновите yaneCompanion для сверки раздачи.';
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
  let latest = '';
  let sending = false;
  let retryAt = 0;
  let blocked = '';

  return function update(sync: RoomPlayback, source: MediaSourceOption, snapshot: PlayerSnapshot) {
    const { room, refresh, report } = sync;
    const state = room.playback;
    const { intent, playback, pending, durationSeconds, positionSeconds } = snapshot;
    const current = JSON.stringify([room.id, room.generation, room.binding, state.version]);
    latest = current;
    if (applying || snapshot.navigation?.pending) return;
    const file = JSON.stringify([room.id, room.generation, source.sourceRef]);
    if (
      blocked &&
      (blocked !== file || playback === 'playing' || (!state.playing && !room.waitingFor.length))
    ) {
      blocked = '';
      sync.requestStart?.();
    }
    if (blocked) {
      sync.status?.('error');
      return;
    }
    if (pending?.type === 'seek') seeking = true;
    if (
      pending ||
      !['playing', 'paused', 'ready', 'ended'].includes(playback) ||
      positionSeconds === null
    ) {
      sync.status?.(playback === 'error' ? 'error' : 'loading');
      return;
    }
    if (!durationSeconds || !Number.isFinite(durationSeconds)) {
      sync.status?.('error');
      report('Нет фиксированной длительности. Выберите другой MP4 или HLS.');
      return;
    }
    const binding = source.provider === 'torrent' ? sync.binding : aniBinding(source);
    if (
      binding !== room.binding ||
      (!binding && (source.provider === 'torrent' || source.provider === 'aniliberty-streaming'))
    ) {
      sync.status?.('error');
      report('Версия видео не совпадает с комнатой.');
      return;
    }
    // A torrent seek may replace the stream. Keep intent and seek across generations.
    const key = JSON.stringify([
      room.id,
      room.generation,
      binding ?? [source.sourceRef, snapshot.source],
    ]);
    if (identity !== key) {
      identity = key;
      version = -1;
      previousIntent = undefined;
      seeking = false;
      retryAt = 0;
    }
    const timeline: Timeline = {
      provider: source.provider,
      edition: binding ?? edition(source),
      durationSeconds,
    };
    const expected = state.timeline;
    if (
      expected &&
      (expected.provider !== timeline.provider ||
        expected.edition !== timeline.edition ||
        Math.abs(durationSeconds - expected.durationSeconds) > 1)
    ) {
      sync.status?.('error');
      report(
        'Версия или длительность видео отличается. Выберите тот же перевод и источник MP4 или HLS (' +
          expected.provider +
          ').',
      );
      return;
    }

    if (snapshot.playbackRate !== 1) {
      sync.status?.('error');
      report('Для совместного просмотра установите скорость 1×.');
      return;
    }
    sync.status?.(playback === 'playing' ? 'watching' : 'ready');
    if (sending || state.version < version || Date.now() < retryAt) return;
    const canControl = room.owner || room.control === 'all';
    const ended = playback === 'ended';
    const playing = intent === 'playing' && !ended;
    const changed = previousIntent !== undefined && intent !== previousIntent;
    const seek = seeking;
    seeking = false;
    previousIntent = intent;

    if (!expected && !room.owner) {
      if (room.wait && playing) {
        applying = true;
        void player
          .pause()
          .catch(() => report('Не удалось приостановить видео.'))
          .finally(() => {
            applying = false;
          });
      }
      report('Ждём запуска видео у владельца.');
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
      if (latest !== current) return;
      if (reposition) await player.seek(target);
      if (latest !== current) return;
      if (shouldPlay && !playing) {
        try {
          await player.play();
        } catch (error) {
          if (latest === current && sync.requestStart) {
            blocked = file;
            sync.requestStart(() => {
              if (blocked !== file) return;
              void player
                .play()
                .then(() => {
                  blocked = '';
                  previousIntent = 'playing';
                  retryAt = 0;
                  sync.requestStart?.();
                })
                .catch(() => report('Не удалось запустить видео. Повторите попытку.'));
            });
          }
          throw error;
        }
      }
      previousIntent = shouldPlay ? 'playing' : 'paused';
    })()
      .catch(() => {
        if (latest !== current) return;
        retryAt = Date.now() + 2000;
        previousIntent = undefined;
        report('Нажмите «Смотреть», чтобы продолжить синхронизацию.');
      })
      .finally(() => {
        applying = false;
      });
  };
}
