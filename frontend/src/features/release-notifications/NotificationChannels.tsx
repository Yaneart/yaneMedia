import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { CheckIcon } from '@/shared/ui/Icons';

const events = [
  ['request', 'Заявка в друзья'],
  ['accept', 'Заявка принята'],
  ['reply', 'Ответ на комментарий'],
  ...(!SERVER_TORRENT_ENABLED
    ? [
        ['invite', 'Приглашение смотреть вместе'],
        ['join', 'Запрос на совместный просмотр'],
      ]
    : []),
  ['release', 'Релизы из избранного'],
];
const channels = [
  ['site', 'Сайт'],
  ['push', 'Push'],
  ['telegram', 'Telegram'],
];

export function NotificationChannels({
  muted,
  pending,
  onChange,
}: {
  muted: string[];
  pending?: { channel: string; enabled: boolean };
  onChange: (value: { channel: string; enabled: boolean }) => void;
}) {
  return (
    <details className="mt-3 rounded-control border border-border bg-surface-elevated/55 text-sm text-text-primary">
      <summary className="cursor-pointer rounded-control p-3 font-semibold hover:text-accent-text focus-visible:outline-2 focus-visible:outline-action">
        Где получать уведомления
      </summary>
      <p className="px-3 pb-3 text-text-secondary">
        Пока сайт открыт на экране, показываем карточки. Когда все вкладки в фоне или закрыты,
        отправляем Push на подключённые устройства. Колокольчик доступен всегда.
      </p>
      <table className="w-full text-center text-xs sm:text-sm">
        <thead className="text-text-secondary">
          <tr>
            <th scope="col" className="pl-3 text-left">
              Событие
            </th>
            {channels.map(([key, label]) => (
              <th scope="col" key={key} className="px-1 py-2">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {events.map(([kind, label]) => (
            <tr key={kind} className="border-t border-border">
              <th scope="row" className="py-2 pl-3 text-left font-medium">
                {label}
              </th>
              {channels.map(([key, name]) => {
                const channel = kind + '.' + key;
                return (
                  <td key={key}>
                    <label className="relative grid min-h-11 min-w-10 cursor-pointer place-items-center">
                      <input
                        type="checkbox"
                        aria-label={label + ' · ' + name}
                        className="peer size-6 cursor-pointer appearance-none rounded-full border border-border bg-control checked:border-action checked:bg-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
                        checked={
                          pending?.channel === channel ? pending.enabled : !muted.includes(channel)
                        }
                        aria-disabled={!!pending}
                        onChange={(event) => {
                          if (!pending) onChange({ channel, enabled: event.currentTarget.checked });
                        }}
                      />
                      <span className="pointer-events-none absolute inset-0 grid place-items-center text-action-text opacity-0 peer-checked:opacity-100">
                        <CheckIcon aria-hidden className="size-3.5" />
                      </span>
                    </label>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-border p-3 text-text-secondary">
        Подключите Telegram и включите доставку у бота. Личные события придут сразу, релизы — по
        выбранному расписанию.
      </p>
    </details>
  );
}
