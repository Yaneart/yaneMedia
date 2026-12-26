import { useEffect, useEffectEvent, useRef } from 'react';
import { getMediaSourcePlaybackIssue, type MediaSourceOption } from '@/entities/media-source';
import { edition, roomPosition, type RoomPlayback } from './playback';

// Before the first local start there is no player for connectPlayback to control.
export function useRoomStart(
  sync: RoomPlayback | undefined,
  source: MediaSourceOption | undefined,
  start: (source: MediaSourceOption) => void,
) {
  const room = sync?.room;
  const timeline = room?.playback.timeline;
  const requested = room && !room.owner && (room.playback.playing || room.waitingFor.length > 0);
  const direct =
    source &&
    source.provider !== 'torrent' &&
    (source.kind === 'mp4' || source.kind === 'hls') &&
    source.url &&
    !getMediaSourcePlaybackIssue(source);
  const mismatch =
    requested &&
    timeline &&
    direct &&
    (timeline.provider !== source.provider ||
      timeline.edition !== (room.binding ?? edition(source)));
  const key =
    sync &&
    requested &&
    timeline &&
    direct &&
    !mismatch &&
    roomPosition(sync) < timeline.durationSeconds
      ? JSON.stringify([room.id, room.generation, room.playback.version, source.sourceRef])
      : undefined;
  const attempted = useRef<string | undefined>(undefined);
  const launch = useEffectEvent(() => {
    if (source) start(source);
  });
  useEffect(() => {
    if (!key || attempted.current === key) return;
    attempted.current = key;
    launch();
  }, [key]);
  return mismatch
    ? 'Выберите тот же источник и перевод, что у владельца (' + timeline.provider + ').'
    : '';
}
