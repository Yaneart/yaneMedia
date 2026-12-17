import { useEffect, useRef, useState } from 'react';
import { getVoiceSocket } from '../friends/useFriends';
import type { Room } from './useRooms';
import { joinVoice, type Speaker } from './voice';

export function RoomVoice({ room }: { room: Room }) {
  const call = useRef<ReturnType<typeof joinVoice> | null>(null);
  const [active, setActive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [error, setError] = useState('');
  useEffect(() => () => call.current?.stop(), []);
  function leave(message = '') {
    call.current?.stop();
    call.current = null;
    setActive(false);
    setSpeakers([]);
    setMuted(false);
    setError(message);
  }
  function join() {
    const socket = getVoiceSocket();
    if (!socket) return leave('Нет связи с комнатой. Попробуйте ещё раз.');
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection || !window.AudioContext)
      return leave('Голосовой чат недоступен в этом браузере.');
    try {
      call.current = joinVoice(socket, room.id, setSpeakers, leave);
      setError('');
      setActive(true);
    } catch {
      leave('Не удалось включить голосовой чат.');
    }
  }
  const button = 'min-h-10 rounded-lg bg-surface px-3 hover:underline';
  return (
    <section aria-label="Голосовой чат" className="flex flex-wrap items-center gap-2 py-2 text-sm">
      {!active ? (
        <>
          <button type="button" className={button} onClick={join}>
            Войти в голосовой чат
          </button>
          <span className="text-caption">
            Прямое соединение может раскрыть ваш IP участникам звонка.
          </span>
        </>
      ) : (
        <>
          {speakers.length ? (
            <button
              type="button"
              className={button}
              onClick={() => {
                call.current?.mute(!muted);
                setMuted(!muted);
              }}
            >
              {muted ? 'Включить микрофон' : 'Выключить микрофон'}
            </button>
          ) : (
            <span>Подключение…</span>
          )}
          <button type="button" className={button} onClick={() => leave()}>
            {speakers.length ? 'Выйти из голосового чата' : 'Отмена'}
          </button>
          {speakers.map(({ id, speaking, connected }, i) => (
            <span key={id} className="flex items-center gap-1 break-all">
              <span
                className={
                  speaking
                    ? 'size-2 rounded-full bg-green-400'
                    : 'size-2 rounded-full bg-current opacity-30'
                }
              />
              {i === 0
                ? 'Вы'
                : (room.members.find((m) => m.userId === id)?.displayName ?? 'Участник')}
              {!connected
                ? ' · подключение…'
                : i === 0 && muted
                  ? ' · микрофон выключен'
                  : speaking
                    ? ' · говорит'
                    : ''}
            </span>
          ))}
        </>
      )}
      {error && <span role="status">{error}</span>}
    </section>
  );
}
