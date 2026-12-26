import { createPortal } from 'react-dom';
import { VoiceSettings } from './VoiceSettings';
import { usePlayerChat } from './usePlayerChat';
import { useVoiceShortcut, preference, remember } from './voiceShortcut';
import { Button, Feedback } from '@/shared';
import { IconButton } from '@/shared/ui/IconButton';
import { SettingsPopover } from '@/shared/ui/SettingsPopover';

import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Room } from './useRooms';
import { joinVoice, type Speaker } from './voice';

function Mic({ muted = false }: { muted?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d="M12 17v4m-4 0h8" />
      {muted ? (
        <path d="M3 3l18 18M9 5a3 3 0 0 1 6 0v6m4-1q0 2-1 3.5M5 10a7 7 0 0 0 11 5.75" />
      ) : (
        <path d="M9 5a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 10a7 7 0 0 0 14 0" />
      )}
    </svg>
  );
}

export function RoomVoice({
  room,
  getVoiceSocket,
  player = null,
  children,
}: {
  room: Pick<Room, 'id' | 'members'>;
  getVoiceSocket: () => WebSocket | undefined;
  player?: HTMLElement | null;
  children: (speakers: Speaker[]) => ReactNode;
}) {
  const target = usePlayerChat(player)?.control;
  const [sounds, setSounds] = useState(() => preference('sounds') !== 'off');
  const [device, setDevice] = useState(() => preference('device'));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const call = useRef<ReturnType<typeof joinVoice> | null>(null);
  const [active, setActive] = useState(false);
  const [radio, setRadio] = useState(() => preference('radio') === 'on');
  const [locked, setLocked] = useState(false);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [error, setError] = useState('');
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      call.current?.stop();
      call.current = null;
    },
    [],
  );
  async function changeDevice(id: string) {
    const current = call.current;
    if (busy || id === device) return;
    setError('');
    setBusy(true);
    try {
      if (current) await current.switchDevice(id);
      if (call.current === current) {
        remember('device', id);
        setDevice(id);
      }
    } catch {
      if (current === call.current) setError('Не удалось переключить микрофон.');
    } finally {
      if (current === call.current) setBusy(false);
    }
  }
  function leave(message = '') {
    call.current?.stop();
    call.current = null;
    setActive(false);
    setBusy(false);
    setNotice('');
    setSpeakers([]);
    setLocked(false);
    setError(message);
  }
  function join() {
    const socket = getVoiceSocket();
    if (!socket) return leave('Нет связи с комнатой. Попробуйте ещё раз.');
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection || !window.AudioContext)
      return leave('Голосовой чат недоступен в этом браузере.');
    try {
      let initial = true;
      call.current = joinVoice(
        socket,
        room.id,
        (list) => {
          if (initial && device && call.current && call.current.device() !== device) {
            setDevice('');
            remember('device', '');
          }
          initial = false;
          setSpeakers(list);
        },
        leave,
        device,
        sounds,
        radio,
      );
      setError('');
      setActive(true);
    } catch {
      leave('Не удалось включить голосовой чат.');
    }
  }

  const ready = speakers.length > 0;
  const toggle = useCallback(() => {
    setLocked(!locked);
    setNotice(!locked ? 'Микрофон выключен' : radio ? 'Рация готова' : 'Микрофон включён');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(''), 1400);
  }, [locked, radio]);
  const shortcut = useVoiceShortcut(ready, toggle, radio && !locked);
  const muted = locked || (radio && !shortcut.held);
  useLayoutEffect(() => {
    if (active) call.current?.mute(muted, radio);
  }, [active, muted, radio]);
  const keyLabel = shortcut.label;
  const label = ready
    ? radio
      ? locked
        ? 'Разблокировать рацию'
        : 'Заблокировать рацию'
      : locked
        ? 'Включить микрофон'
        : 'Выключить микрофон'
    : active
      ? 'Отменить подключение'
      : 'Войти в голосовой чат';
  const visible = speakers.map((s, i) => (i ? s : { ...s, muted, speaking: !muted && s.speaking }));
  const instruction = shortcut.talk.label
    ? 'Удерживайте ' + shortcut.talk.label
    : 'Назначьте клавишу рации';
  const hint =
    (ready && radio && !locked ? instruction + ' · ' : '') +
    label +
    (ready && keyLabel ? ' · ' + keyLabel : '');
  const talking = visible
    .filter((s) => s.speaking)
    .map((s) => room.members.find((p) => p.userId === s.id)?.displayName ?? 'Участник')
    .join(', ');
  return (
    <>
      {children(visible)}
      {ready &&
        target &&
        createPortal(
          <>
            <button
              type="button"
              slot="controls"
              className="voice-mic"
              data-muted={muted}
              data-yp-control=""
              aria-label={label}
              aria-description={hint}
              data-tooltip={hint}
              onClick={toggle}
            >
              <Mic muted={muted} />
            </button>
            {talking && (
              <div
                slot="overlay"
                className="pointer-events-none absolute left-[3%] top-[12%] z-2 flex max-w-[40%] motion-safe:transition-opacity starting:opacity-0 items-center gap-2 rounded-full bg-black/65 px-3 py-1.5 text-sm text-white"
              >
                <span className="size-2 shrink-0 rounded-full bg-emerald-400" />
                <span className="truncate">{talking}</span>
              </div>
            )}
          </>,
          target,
        )}
      {notice &&
        createPortal(
          <div
            role="status"
            slot="overlay"
            className={
              'pointer-events-none z-50 flex items-center gap-2 rounded-full bg-black/80 px-4 py-2 text-sm text-white shadow-overlay motion-safe:transition-opacity starting:opacity-0 ' +
              (target
                ? 'absolute left-1/2 top-[20%] -translate-x-1/2'
                : 'fixed bottom-8 left-1/2 -translate-x-1/2 whitespace-nowrap')
            }
          >
            <Mic muted={muted} />
            {notice}
          </div>,
          target ?? document.body,
        )}
      <div
        role="group"
        aria-label="Голосовой чат"
        className="flex h-10 w-36 gap-0.5 p-0.5 shrink-0 items-center rounded-full border border-context-border bg-surface-elevated shadow-sm"
      >
        <Button
          variant="bare"
          size="custom"
          aria-label={label}
          aria-description={hint}
          data-hint={hint}
          className={
            'h-8.5 flex-1 rounded-full! text-sm hover:bg-interactive-hover ' +
            (ready
              ? muted
                ? 'bg-error/10 text-error'
                : 'bg-success/10 text-success'
              : 'hover:text-accent-text')
          }
          onClick={ready ? toggle : active ? () => leave() : join}
        >
          {active && !ready ? (
            <span className="size-4 rounded-full border-2 border-action border-t-transparent motion-safe:animate-spin" />
          ) : (
            <Mic muted={muted} />
          )}
          {!ready && <span>{active ? 'Стоп' : 'Голос'}</span>}
        </Button>
        {ready && (
          <IconButton
            variant="bare"
            size="custom"
            aria-label="Выйти из голосового чата"
            data-hint="Выйти из голосового чата"
            className="motion-safe:starting:opacity-0 motion-safe:starting:scale-90 h-8.5 w-11 rounded-full! text-error hover:bg-error/15"
            onClick={() => leave()}
          >
            <svg
              width="21"
              height="21"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2 12Q12 3 22 12v4q0 1-1 1l-5-2v-3q-4-1-8 0v3l-5 2q-1 0-1-1Z" />
            </svg>
          </IconButton>
        )}
        <span className="h-4 w-px bg-border" />
        <SettingsPopover
          trigger={
            <svg
              width="18"
              height="18"
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="motion-safe:transition-transform group-aria-expanded:rotate-180"
            >
              <path
                d="m5 8 5 5 5-5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
          }
          triggerLabel="Настройки голосового чата"
          triggerSize="custom"
          triggerClassName="group h-8.5 w-9 rounded-full! aria-expanded:text-accent-text"
          align="center"
          onOpenChange={() => shortcut.record(false)}
        >
          <VoiceSettings
            room={room}
            speakers={visible}
            call={call.current}
            device={device}
            changeDevice={changeDevice}
            busy={busy || (active && !ready)}
            shortcut={shortcut}
            radio={radio}
            onRadio={() => {
              setNotice('');
              setRadio(!radio);
              remember('radio', radio ? 'off' : 'on');
            }}
            sounds={sounds}
            onSounds={() => {
              call.current?.setSounds(!sounds);
              setSounds(!sounds);
              remember('sounds', sounds ? 'off' : 'on');
            }}
          />
        </SettingsPopover>
      </div>
      {error && (
        <div className="absolute left-3 top-full z-30 max-w-[calc(100%-1.5rem)] rounded-control bg-surface-elevated shadow-overlay">
          <Feedback compact tone="error" onDismiss={() => setError('')}>
            {error}
          </Feedback>
        </div>
      )}
    </>
  );
}
