import { WatchTargetContext } from '../friends/WatchingContext';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import { Button, Feedback, actionLink } from '@/shared';
import { useFriends } from '../friends/useFriends';
import { InviteButton } from './RoomInvites';
import {
  viewerLabels,
  postRoom,
  roomLabel,
  roomPath,
  useRoomAction,
  useRooms,
  type Content,
  type Room,
} from './useRooms';

function Avatar({ member }: { member: Room['members'][number] }) {
  const url = mapAvatarUrl(member.avatarUrl);
  return (
    <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-surface-elevated text-sm font-semibold ring-2 ring-surface">
      {url ? (
        <img src={url} className="size-full object-cover" alt="" />
      ) : (
        member.displayName.slice(0, 1)
      )}
    </span>
  );
}

function Guests({ room }: { room: Room }) {
  const friends = useFriends();
  const [search, setSearch] = useState('');
  const rows =
    friends.data?.filter(
      (p) =>
        p.status === 'friends' &&
        (p.displayName + ' @' + p.handle).toLowerCase().includes(search.trim().toLowerCase()),
    ) ?? [];
  return (
    <>
      <input
        type="search"
        aria-label="Поиск друзей"
        placeholder="Имя или никнейм"
        className="w-full rounded-control border border-context-border bg-surface px-3 py-2 focus:outline-action"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {friends.isError ? (
        <Feedback compact tone="error">
          Не удалось загрузить друзей
        </Feedback>
      ) : friends.isPending ? (
        'Загружаем друзей…'
      ) : !rows.length ? (
        <p className="text-sm text-text-secondary">Друзья не найдены</p>
      ) : (
        [true, false, undefined].map((online) => {
          const group = rows.filter((p) => p.online === online);
          return (
            group.length > 0 && (
              <section key={String(online)} className="space-y-2">
                <h3 className="text-caption font-semibold text-text-secondary">
                  {online === undefined ? 'Статус скрыт' : online ? 'В сети' : 'Не в сети'}
                </h3>
                {group.map((p) => (
                  <div className="flex flex-wrap items-center justify-between gap-2" key={p.userId}>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Avatar member={p} />
                      <div className="min-w-0 text-sm">
                        <p className="truncate font-medium">{p.displayName}</p>
                        <p className="truncate text-text-secondary">@{p.handle}</p>
                      </div>
                    </div>
                    <InviteButton room={room} userId={p.userId} />
                  </div>
                ))}
              </section>
            )
          );
        })
      )}
    </>
  );
}

function Waiting({ room }: { room: Room }) {
  const action = useRoomAction();
  function change(value: string) {
    action.mutate(() =>
      postRoom('/' + room.id + '/waiting', { action: value, version: room.playback.version }),
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
      <span role="status" className="wrap-anywhere">
        Ждём до 30 с —{' '}
        {room.members
          .filter((p) => room.waitingFor.includes(p.userId))
          .map((p) => p.displayName)
          .join(', ')}
      </span>
      {room.owner && (
        <Button size="small" disabled={action.isPending} onClick={() => change('skip')}>
          Продолжить сейчас
        </Button>
      )}
      {(room.owner || room.control === 'all') && (
        <Button
          size="small"
          variant="subtle"
          disabled={action.isPending}
          onClick={() => change('pause')}
        >
          Оставить на паузе
        </Button>
      )}
      {action.isError && 'Состояние изменилось. Повторите попытку.'}
    </div>
  );
}

function OwnerTools({ room }: { room: Room }) {
  const action = useRoomAction();
  const [link, setLink] = useState<{ url: string; expiresAt: number }>();
  const [copied, setCopied] = useState(false);
  function copy() {
    action.mutate(async () => {
      const ticket = await postRoom<{ invitationId: string; expiresAt: number }>(
        '/' + room.id + '/link',
      );
      const url = location.origin + '/#join=' + room.id + '.' + ticket.invitationId;
      setLink({ url, expiresAt: ticket.expiresAt });
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
      } catch {
        setCopied(false);
      }
    });
  }
  return (
    <>
      <p className="text-sm text-text-secondary">
        Для синхронизации выберите один перевод и источник MP4 или HLS либо один файл раздачи в
        yaneCompanion на каждом компьютере. Скорость — 1×. Реклама у каждого своя. Встроенные плееры
        не синхронизируются.
        {room.binding?.startsWith('torrent:') &&
          ' Друзья увидят идентификатор раздачи, номер и размер файла. Каждый запускает загрузку сам.'}
      </p>
      <fieldset disabled={action.isPending} className="space-y-2">
        <legend className="text-caption font-semibold text-text-secondary">
          Управление просмотром
        </legend>
        <div className="flex flex-wrap gap-2">
          {(['owner', 'all'] as const).map((control) => (
            <Button
              key={control}
              size="small"
              aria-pressed={control === room.control}
              variant={control === room.control ? 'primary' : 'subtle'}
              onClick={() => action.mutate(() => postRoom('/' + room.id + '/control', { control }))}
            >
              {control === 'owner' ? 'Только я' : 'Все'}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {(['continue', 'wait'] as const).map((value) => {
            const active = room.wait === (value === 'wait');
            return (
              <Button
                key={value}
                size="small"
                aria-pressed={active}
                variant={active ? 'primary' : 'subtle'}
                onClick={() =>
                  action.mutate(() =>
                    postRoom('/' + room.id + '/waiting', {
                      action: value,
                      version: room.playback.version,
                    }),
                  )
                }
              >
                {value === 'wait' ? 'Ждать всех' : 'Продолжать просмотр'}
              </Button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="small" variant="subtle" onClick={copy}>
            Скопировать ссылку
          </Button>
          {room.linkExpiresAt && (
            <Button
              size="small"
              variant="text"
              onClick={() => action.mutate(() => postRoom('/' + room.id + '/revoke'))}
            >
              Отозвать
            </Button>
          )}
        </div>
        <p className="text-caption text-text-secondary">
          Только для друзей ·{' '}
          {room.linkExpiresAt
            ? 'до ' + new Date(room.linkExpiresAt).toLocaleTimeString('ru')
            : 'на 10 минут'}
        </p>
        {link &&
          room.linkExpiresAt === link.expiresAt &&
          (copied ? (
            <p role="status">Ссылка скопирована</p>
          ) : (
            <input
              aria-label="Ссылка для копирования"
              className="w-full"
              readOnly
              onFocus={(e) => e.target.select()}
              value={link.url}
            />
          ))}
      </fieldset>
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось обновить комнату
        </Feedback>
      )}
      <Guests room={room} />
    </>
  );
}

function RoomDialog({ room, other, close }: { room?: Room; other?: Room; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const action = useRoomAction();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const current = room ?? other;
  return (
    <dialog
      ref={ref}
      aria-label="Смотреть вместе"
      onCancel={close}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md space-y-4 overflow-auto rounded-card border border-border bg-popover p-4 text-text-primary shadow-overlay backdrop:bg-black/60 sm:p-6"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-heading font-semibold">Смотреть вместе</h2>
        <Button size="small" variant="subtle" iconOnly aria-label="Закрыть" onClick={close}>
          ×
        </Button>
      </header>
      {!current ? (
        <p role="status">Комната закрыта или доступ отозван</p>
      ) : (
        <>
          {other ? (
            <Link className={actionLink.text} to={roomPath(other)} onClick={close}>
              Вернуться в комнату «{roomLabel(other)}»
            </Link>
          ) : (
            <p className="text-sm wrap-anywhere">{roomLabel(current)}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {current.members.map((p) => (
              <span
                key={p.userId}
                className="flex min-w-0 items-center gap-2 rounded-full bg-surface pr-3 text-sm"
              >
                <Avatar member={p} />
                <span className="min-w-0 wrap-anywhere">
                  {p.displayName} · {viewerLabels[current.statuses[p.userId]]}
                </span>
              </span>
            ))}
          </div>
          {!!current.waitingFor.length && <Waiting room={current} />}
          {room?.owner && <OwnerTools room={room} />}
          <Button
            variant="danger"
            size="small"
            disabled={action.isPending}
            onClick={() =>
              action.mutate(async () => {
                await postRoom('/' + current.id + '/leave');
                close();
              })
            }
          >
            {current.owner ? 'Завершить комнату' : 'Выйти из комнаты'}
          </Button>
          {action.isError && (
            <Feedback compact tone="error">
              Не удалось выйти
            </Feedback>
          )}
        </>
      )}
    </dialog>
  );
}

function WatchlistInvite({
  peer,
  content,
  blocked,
  room,
}: {
  peer: string;
  content: Content;
  blocked?: string;
  room?: Room;
}) {
  const friends = useFriends();
  const action = useRoomAction();
  const person = friends.data?.find((p) => p.userId === peer && p.status === 'friends');
  if (!person) return friends.isPending ? null : <span>Приглашение недоступно</span>;
  if (room)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span>@{person.handle}</span>
        <InviteButton room={room} userId={peer} />
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="small"
        disabled={!!blocked || action.isPending}
        onClick={() =>
          action.mutate(async () => {
            const created = await postRoom<{ id: string }>('', { ...content, control: 'owner' });
            await postRoom('/' + created.id + '/invite', { userId: peer });
          })
        }
      >
        Пригласить @{person.handle}
      </Button>
      {blocked && <span className="text-caption">{blocked}</span>}
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось отправить приглашение.
        </Feedback>
      )}
    </div>
  );
}

export function RoomToolbar({
  content,
  authenticated,
  unavailable,
  room,
}: {
  content: Content;
  unavailable?: string;
  authenticated: boolean;
  room?: Room;
}) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const rooms = useRooms();
  const action = useRoomAction();
  const [params] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(params.get('room'));
  const list = rooms.data?.rooms ?? [];
  const owner = list.find((r) => r.owner);
  const id = room?.id;
  const setTarget = useContext(WatchTargetContext);
  const target = id
    ? id + '\n'
    : !owner && !unavailable && !params.has('room')
      ? '\n' + JSON.stringify(content)
      : undefined;
  useEffect(() => {
    setTarget?.(target);
    return () => setTarget?.(undefined);
  }, [setTarget, target]);
  useEffect(() => {
    if (id) setActiveId(id);
  }, [id]);
  function show() {
    if (!authenticated) {
      void navigate('/login?returnTo=' + encodeURIComponent(pathname + search));
      return;
    }
    if (room || owner) setOpen(true);
    else
      action.mutate(
        async () => {
          const created = await postRoom<{ id: string }>('', { ...content, control: 'owner' });
          setActiveId(created.id);
          if (params.has('room')) {
            const next = new URLSearchParams(params);
            next.set('room', created.id);
            void navigate({ search: next.toString() }, { replace: true });
          }
        },
        { onSuccess: () => setOpen(true) },
      );
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          title={(!room && !owner && unavailable) || 'Смотреть вместе'}
          aria-label="Смотреть вместе"
          aria-haspopup={authenticated ? 'dialog' : undefined}
          disabled={
            action.isPending ||
            (authenticated && (rooms.isPending || (!room && !owner && !!unavailable)))
          }
          onClick={show}
          className="grid size-10 shrink-0 place-items-center rounded-full border border-context-border bg-surface-elevated shadow-sm transition-colors hover:border-action hover:text-accent-text focus-visible:outline-action"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            aria-hidden="true"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M4 10h12M10 4v12" />
          </svg>
        </button>
        {authenticated && params.get('invite') && !rooms.isPending && (
          <WatchlistInvite
            peer={params.get('invite')!}
            content={content}
            room={room?.owner ? room : undefined}
            blocked={
              owner || room ? 'Сначала завершите текущую комнату или выйдите из неё.' : unavailable
            }
          />
        )}
        {room && (
          <>
            <div className="flex -space-x-2">
              {room.members.slice(0, 3).map((p) => (
                <button
                  type="button"
                  key={p.userId}
                  className="group relative rounded-full focus-visible:outline-action"
                  aria-label={p.displayName}
                  onClick={show}
                >
                  <Avatar member={p} />
                  <span className="absolute bottom-full left-0 z-10 mb-2 hidden max-w-36 truncate rounded-control bg-popover px-2 py-1 text-caption shadow-overlay group-hover:block group-focus:block">
                    {p.displayName}
                  </span>
                </button>
              ))}
            </div>
            <span className="text-sm" aria-label={'Участников: ' + room.members.length}>
              {room.members.length}
            </span>
          </>
        )}
      </div>
      {!!room?.waitingFor.length && !open && <Waiting room={room} />}
      {action.isError || rooms.isError ? (
        <Feedback compact tone="error">
          Комната недоступна
        </Feedback>
      ) : (
        activeId &&
        rooms.isSuccess &&
        !list.some((r) => r.id === activeId) &&
        !open && (
          <Feedback compact onDismiss={() => setActiveId(null)}>
            Комната закрыта или доступ отозван
          </Feedback>
        )
      )}
      {open && (
        <RoomDialog room={room} other={room ? undefined : owner} close={() => setOpen(false)} />
      )}
    </>
  );
}
