import { SettingsSwitch } from '@/shared/ui/SettingsPopover';
import { useEffect, useState } from 'react';
import { Button, Select } from '@/shared';
import { IconButton } from '@/shared/ui/IconButton';
import { CloseIcon } from '@/shared/ui/Icons';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import type { Room } from './useRooms';
import type { Speaker, joinVoice } from './voice';
import type { useVoiceShortcut } from './voiceShortcut';

type Settings = {
  room: Pick<Room, 'members'>;
  speakers: Speaker[];
  call: ReturnType<typeof joinVoice> | null;
  device: string;
  changeDevice: (id: string) => void;
  busy: boolean;
  shortcut: ReturnType<typeof useVoiceShortcut>;
  radio: boolean;
  onRadio: () => void;
  sounds: boolean;
  onSounds: () => void;
};

export function VoiceSettings({
  room,
  speakers,
  call,
  device,
  changeDevice,
  busy,
  shortcut,
  radio,
  onRadio,
  sounds,
  onSounds,
}: Settings) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const ready = speakers.length > 0;
  useEffect(() => {
    let live = true;
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    const refresh = () =>
      void media
        .enumerateDevices()
        .then((list) => {
          if (live)
            setInputs(
              list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'),
            );
        })
        .catch(() => {
          if (live) setInputs([]);
        });
    refresh();
    media.addEventListener('devicechange', refresh);
    return () => {
      live = false;
      media.removeEventListener('devicechange', refresh);
    };
  }, [ready]);
  const options = [
    { value: 'default', label: 'По умолчанию' },
    ...inputs.map((d, i) => ({ value: d.deviceId, label: d.label || 'Микрофон ' + (i + 1) })),
  ];
  return (
    <>
      <div className="flex items-center justify-between font-bold text-base">
        Голосовой чат
        {ready && (
          <span className="rounded-full bg-watermark/15 px-2.5 py-0.5 text-caption text-accent-text">
            {speakers.length}
          </span>
        )}
      </div>
      {ready && (
        <div className="mt-3 max-h-44 space-y-3 overflow-y-auto overscroll-contain pb-1">
          {speakers.map(({ id, speaking, connected, muted, route, receiving }, i) => {
            const member = room.members.find((p) => p.userId === id);
            const name = member?.displayName ?? (i ? 'Участник' : 'Вы');
            const url = member && mapAvatarUrl(member.avatarUrl);
            return (
              <div key={id} className="flex items-center gap-3 px-1">
                <span
                  data-speaking={speaking}
                  className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/20 font-semibold ring-2 ring-transparent ring-offset-2 ring-offset-popover motion-safe:transition-shadow data-[speaking=true]:ring-emerald-400"
                >
                  {url ? (
                    <img src={url} alt="" className="size-full object-cover" />
                  ) : (
                    name.slice(0, 1)
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">
                    {name}
                    {!i && member && ' (Вы)'}
                  </div>
                  <div
                    className={
                      'text-caption ' +
                      (muted ? 'text-error' : speaking ? 'text-success' : 'text-text-secondary')
                    }
                  >
                    {!connected
                      ? 'Подключение…'
                      : muted
                        ? 'Микрофон выключен'
                        : speaking
                          ? 'Говорит'
                          : 'В звонке'}
                    {!!i && connected && (
                      <div className="text-text-secondary">
                        {route === 'relay'
                          ? 'Через TURN'
                          : route === 'direct'
                            ? 'Напрямую'
                            : 'Проверяем связь…'}
                        {!muted &&
                          receiving !== undefined &&
                          (receiving ? ' · Аудио поступает' : ' · Нет аудиоданных')}
                      </div>
                    )}
                  </div>
                </div>
                {!!i && (
                  <input
                    type="range"
                    aria-label={'Громкость ' + name}
                    className="h-8 w-20 accent-watermark"
                    disabled={!connected}
                    min="0"
                    max="100"
                    defaultValue={call?.getVolume(id) ?? 100}
                    onChange={(e) => call?.volume(id, e.target.valueAsNumber / 100)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-3 space-y-3 border-t border-context-border pt-3">
        <div>
          <div className="mb-1.5 text-caption text-text-secondary">Микрофон</div>
          <fieldset disabled={busy} className="min-w-0">
            <Select
              className="w-full"
              aria-label="Микрофон"
              placeholder="По умолчанию"
              options={options}
              allowEmpty={false}
              menuPlacement="inline"
              value={device || 'default'}
              onChange={(v) => changeDevice(v === 'default' ? '' : (v ?? ''))}
            />
          </fieldset>
        </div>
        <ShortcutRow title="Клавиша мута" shortcut={shortcut} />
        <div>
          <ShortcutRow title="Клавиша рации" shortcut={shortcut.talk} />
          {radio && (
            <p className="mt-1 text-caption text-text-secondary">
              {shortcut.talk.label
                ? 'Удерживайте клавишу, чтобы говорить.'
                : 'Назначьте клавишу, чтобы говорить.'}
            </p>
          )}
        </div>
        <SettingsSwitch checked={radio} onToggle={onRadio}>
          Режим рации
        </SettingsSwitch>
        <SettingsSwitch checked={sounds} onToggle={onSounds}>
          Звуки звонка
        </SettingsSwitch>
      </div>
    </>
  );
}

function ShortcutRow({
  title,
  shortcut,
}: {
  title: string;
  shortcut: Settings['shortcut']['talk'];
}) {
  const label = shortcut.recording ? 'Нажмите клавишу' : shortcut.label || 'Назначить';
  return (
    <>
      <div className="flex items-center gap-1">
        <span className="mr-auto">{title}</span>
        <Button
          aria-label={title + ' · ' + label}
          size="small"
          variant="secondary"
          className="max-w-[55%] break-words"
          onClick={() => shortcut.record(!shortcut.recording)}
          onBlur={() => shortcut.record(false)}
        >
          {label}
        </Button>
        {shortcut.label && (
          <IconButton
            size="small"
            variant="ghost"
            aria-label={'Убрать сочетание · ' + title}
            onClick={shortcut.clear}
          >
            <CloseIcon className="size-4" />
          </IconButton>
        )}
      </div>

      {shortcut.conflict && (
        <p role="alert" className="text-caption text-error">
          Сочетание уже занято. Нажмите другое.
        </p>
      )}
    </>
  );
}
