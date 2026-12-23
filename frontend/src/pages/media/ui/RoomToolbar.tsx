import { shortId } from '@/shared/routing/linkIds';
import GroupIcon from '@mingcute/react/core-regular/group';
import InviteIcon from '@mingcute/react/core-regular/user-add';
import LinkIcon from '@mingcute/react/core-regular/link-2';
import { RoomVoice } from '@/features/rooms/RoomVoice';
import { isBackdropClick } from '@/shared/ui/isBackdropClick';
import { createMediaPath, createPublicProfilePath } from '@/shared/routing/routes';
import { LiveSocketContext, WatchTargetContext } from '@/features/friends/WatchingContext';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import { CloseIcon, ExitIcon, SearchIcon } from '@/shared/ui/Icons';
import { Button, Feedback, Select, YaneMark, actionLink } from '@/shared';
import { useFriends } from '@/features/friends/useFriends';
import { InviteButton } from '@/features/rooms/RoomInvites';
import {
  viewerLabels,
  postRoom,
  roomPath,
  useRoomAction,
  useRooms,
  type Content,
  type Room,
} from '@/features/rooms/useRooms';

function Avatar({ member, online }: { online?: boolean; member: Room['members'][number] }) {
  const url = mapAvatarUrl(member.avatarUrl);
  return (
    <span
      data-online={online}
      className="data-[online=true]:ring-success grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 text-accent-text text-sm font-semibold ring-2 ring-surface"
    >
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
        !room.members.some((m) => m.userId === p.userId) &&
        (p.displayName + ' @' + p.handle).toLowerCase().includes(search.trim().toLowerCase()),
    ) ?? [];
  return (
    <>
      <div className="sticky -mt-4 -top-4 z-10 bg-surface-elevated py-4">
        <SearchIcon className="absolute left-3 top-7 size-5 text-text-secondary" />
        <input
          type="search"
          aria-label="Поиск друзей"
          placeholder="Имя или никнейм"
          className="w-full rounded-control border border-context-border bg-background/60 h-11 pl-10 pr-3 focus:outline-action"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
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
              <section key={String(online)} className="space-y-1">
                <h3 className="text-caption font-semibold text-text-secondary">
                  {online === undefined ? 'Статус скрыт' : online ? 'В сети' : 'Не в сети'}
                </h3>
                {group.map((p) => (
                  <div
                    className="flex items-center justify-between gap-2 rounded-control px-1.5 py-2.5 transition-colors hover:bg-watermark/5 sm:px-3"
                    key={p.userId}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Avatar member={p} online={online} />
                      <div className="min-w-0 text-sm">
                        <p className="truncate font-semibold" data-hint={p.displayName}>
                          {p.displayName}
                        </p>
                        <p className="truncate text-text-secondary" data-hint={'@' + p.handle}>
                          @{p.handle}
                        </p>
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

function InviteLink({ room }: { room: Room }) {
  const action = useRoomAction();
  const [link, setLink] = useState<{ url: string; expiresAt: number }>();
  const [copied, setCopied] = useState(false);
  function copy() {
    action.mutate(async () => {
      const ticket = await postRoom<{ invitationId: string; expiresAt: number }>(
        '/' + room.id + '/link',
      );
      const url =
        location.origin + '/#join=' + shortId(room.id) + '.' + shortId(ticket.invitationId);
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
      <fieldset
        disabled={action.isPending}
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex flex-wrap gap-2">
          <Button size="small" variant="subtle" onClick={copy}>
            <LinkIcon aria-hidden="true" className="size-4" />
            {copied && link && room.linkExpiresAt === link.expiresAt
              ? 'Ссылка скопирована'
              : 'Скопировать ссылку'}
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
        {link && room.linkExpiresAt === link.expiresAt && !copied && (
          <input
            aria-label="Ссылка для копирования"
            className="w-full"
            readOnly
            onFocus={(e) => e.target.select()}
            value={link.url}
          />
        )}
      </fieldset>
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось обновить комнату
        </Feedback>
      )}
    </>
  );
}

function Settings({ room }: { room: Room }) {
  const action = useRoomAction();
  return (
    <>
      <fieldset
        disabled={action.isPending}
        className="grid min-w-0 gap-3 rounded-2xl border border-context-border bg-watermark/5 p-3 sm:grid-cols-2 sm:p-4"
      >
        <div className="grid min-w-0 gap-1.5">
          <span className="text-sm text-text-secondary">Кто управляет плеером</span>
          <Select
            aria-label="Кто управляет плеером"
            value={room.control}
            placeholder="Управление"
            allowEmpty={false}
            matchMenuWidth
            options={[
              { value: 'owner', label: 'Только я' },
              { value: 'all', label: 'Все участники' },
            ]}
            onChange={(control) =>
              action.mutate(() => postRoom('/' + room.id + '/control', { control }))
            }
          />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <span className="text-sm text-text-secondary">Если кто-то отстаёт</span>
          <Select
            aria-label="Если кто-то отстаёт"
            value={room.wait ? 'wait' : 'continue'}
            placeholder="Ожидание"
            allowEmpty={false}
            matchMenuWidth
            options={[
              { value: 'continue', label: 'Смотреть дальше' },
              { value: 'wait', label: 'Ждать всех' },
            ]}
            onChange={(value) =>
              action.mutate(() =>
                postRoom('/' + room.id + '/waiting', {
                  action: value,
                  version: room.playback.version,
                }),
              )
            }
          />
        </div>
      </fieldset>
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось изменить настройки
        </Feedback>
      )}
      {room.binding?.startsWith('torrent:') && (
        <p className="text-sm text-text-secondary">
          Друзья увидят идентификатор раздачи, номер и размер файла. Каждый запускает загрузку сам.
        </p>
      )}
    </>
  );
}

function RoomDialog({
  room,
  other,
  close,
  onLeave,
  create,
}: {
  onLeave: () => void;
  create?: () => Promise<void>;
  room?: Room;
  other?: Room;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const action = useRoomAction();
  const [invite, setInvite] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const current = room ?? other;
  return (
    <dialog
      data-owner={!!room?.owner}
      ref={ref}
      aria-label="Смотреть вместе"
      onCancel={close}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.button === 0 && isBackdropClick(event);
      }}
      onClick={(event) => {
        const dismiss = pressedBackdrop.current && isBackdropClick(event);
        pressedBackdrop.current = false;
        if (dismiss) close();
      }}
      className="social-enter fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-1.5rem)] max-w-144 overflow-hidden [scrollbar-width:thin] rounded-card border border-context-border bg-surface-elevated text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-sm open:flex open:flex-col data-[owner=true]:h-152 sm:data-[owner=true]:h-124 [@media(max-height:560px)]:overflow-y-auto"
    >
      <header className="relative shrink-0 overflow-hidden bg-linear-to-br from-watermark/20 to-watermark/5 p-4 sm:px-6 sm:py-5">
        <YaneMark className="pointer-events-none absolute -top-12 right-12 size-48 rotate-[138deg] text-watermark opacity-15" />
        <div className="relative flex items-center justify-between gap-2 [&>button]:shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold sm:text-heading">Смотреть вместе</h2>
            {room && (
              <p className="mt-0.5 truncate text-sm text-text-secondary" data-hint={room.title}>
                {room.title}
              </p>
            )}
          </div>
          <Button size="small" variant="subtle" iconOnly aria-label="Закрыть" onClick={close}>
            <CloseIcon className="size-5" />
          </Button>
        </div>
        {room?.owner && (
          <div className="relative mt-4 grid grid-cols-2 gap-1 rounded-2xl bg-background/70 p-1">
            {['Комната', 'Пригласить'].map((label, i) => (
              <Button
                key={label}
                size="small"
                variant="bare"
                aria-pressed={invite === !!i}
                className="px-1! text-text-secondary hover:text-text-primary aria-pressed:bg-surface-elevated aria-pressed:shadow-sm aria-pressed:text-accent-text"
                onClick={() => setInvite(!!i)}
              >
                {i ? (
                  <InviteIcon aria-hidden="true" className="size-4" />
                ) : (
                  <GroupIcon aria-hidden="true" className="size-4" />
                )}
                {label}
              </Button>
            ))}
          </div>
        )}
      </header>
      <div
        key={String(invite)}
        className="social-enter min-h-0 flex-auto [@media(max-height:560px)]:shrink-0 space-y-3 overflow-y-auto overscroll-contain p-4 [scrollbar-width:thin] [scrollbar-color:var(--color-context-border)_transparent] sm:px-6"
      >
        {!current ? (
          <p role="status">Комната закрыта или доступ отозван</p>
        ) : room?.owner && invite ? (
          <Guests room={room} />
        ) : (
          <>
            {other && (
              <div className="space-y-3">
                <div>
                  <p className="text-caption text-text-secondary">Вы уже в комнате</p>
                  <p className="line-clamp-2 font-semibold wrap-anywhere">{other.title}</p>
                </div>
                <Link
                  className={actionLink.subtle + ' w-full'}
                  to={roomPath(other)}
                  onClick={close}
                >
                  Вернуться в комнату
                </Link>
              </div>
            )}
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              Участники{' '}
              <span className="rounded-full bg-watermark/10 px-2 text-accent-text">
                {current.members.length}
              </span>
            </h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {current.members.map((p) => (
                <li
                  key={p.userId}
                  className="flex min-w-0 items-center gap-3 rounded-2xl border border-border bg-background/40 p-3 only:col-span-full"
                >
                  <Link
                    to={createPublicProfilePath(p.handle)}
                    target="_blank"
                    rel="noopener"
                    aria-label={'Профиль ' + p.displayName}
                    className="rounded-full hover:ring-2 hover:ring-watermark"
                  >
                    <Avatar member={p} />
                  </Link>
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-semibold" data-hint={p.displayName}>
                      {p.displayName}
                    </p>
                    <p className="flex items-center gap-1.5 text-caption text-text-secondary">
                      <span
                        aria-hidden="true"
                        data-status={current.statuses[p.userId]}
                        className="size-1.5 shrink-0 rounded-full bg-text-secondary data-[status=ready]:bg-success data-[status=watching]:bg-success data-[status=error]:bg-error data-[status=loading]:bg-accent-text"
                      />
                      {viewerLabels[current.statuses[p.userId]]}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            {!!current.waitingFor.length && <Waiting room={current} />}

            {!other && !current.owner && (
              <p className="text-sm text-text-secondary">
                {current.control === 'all'
                  ? 'Плеером управляют все участники'
                  : 'Плеером управляет владелец'}
              </p>
            )}
          </>
        )}
      </div>
      {room?.owner && !invite && (
        <div className="shrink-0 px-4 pb-4 sm:px-6 sm:pb-5">
          <Settings room={room} />
        </div>
      )}
      {current && (
        <footer className="shrink-0 border-t border-context-border px-4 py-3 sm:px-6">
          {other && create && (
            <Button
              disabled={action.isPending}
              className="mb-2 w-full"
              onClick={() => action.mutate(create)}
            >
              {other.owner ? 'Завершить и создать новую' : 'Выйти и создать новую'}
            </Button>
          )}
          {room?.owner && invite ? (
            <InviteLink room={room} />
          ) : (
            <Button
              variant="bare"
              className="w-full text-error hover:bg-error/10 focus-visible:bg-error/10"
              disabled={action.isPending}
              onClick={() =>
                action.mutate(async () => {
                  await postRoom('/' + current.id + '/leave');
                  onLeave();
                })
              }
            >
              <ExitIcon className="size-5" aria-hidden="true" />
              {current.owner ? 'Завершить комнату' : 'Выйти из комнаты'}
            </Button>
          )}
          {action.isError && (
            <Feedback compact tone="error">
              Не удалось изменить комнату
            </Feedback>
          )}
        </footer>
      )}
    </dialog>
  );
}

function WatchlistInvite({
  peer,
  create,
  blocked,
  room,
}: {
  peer: string;
  create: (peer: string) => Promise<void>;
  blocked?: string;
  room?: Room;
}) {
  const friends = useFriends();
  const action = useRoomAction();
  const person = friends.data?.find(
    (p) => (p.handle === peer || p.userId === peer) && p.status === 'friends',
  );
  if (!person) return friends.isPending ? null : <span>Приглашение недоступно</span>;
  if (room)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span>@{person.handle}</span>
        <InviteButton room={room} userId={person.userId} />
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="small"
        disabled={!!blocked || action.isPending}
        onClick={() => action.mutate(() => create(person.userId))}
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
  requestedRoom,
  player,
  room,
}: {
  content: Content;
  unavailable?: string;
  requestedRoom: string | null;
  player: HTMLElement | null;
  authenticated: boolean;
  room?: Room;
}) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const rooms = useRooms();
  const action = useRoomAction();
  const { mediaRef } = useParams();
  const params = new URLSearchParams(search);
  function replaceRoomPath(code?: string) {
    params.delete('room');
    void navigate(
      { pathname: createMediaPath(mediaRef ?? content.mediaRef, code), search: params.toString() },
      { replace: true },
    );
  }
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(requestedRoom);
  const list = rooms.data?.rooms ?? [];
  const active = list[0];
  const id = room?.id;
  const getVoiceSocket = useContext(LiveSocketContext);
  const setTarget = useContext(WatchTargetContext);
  const target = id
    ? id + '\n'
    : !active && !unavailable && !requestedRoom
      ? '\n' + JSON.stringify(content)
      : undefined;
  useEffect(() => {
    setTarget?.(target);
    return () => setTarget?.(undefined);
  }, [setTarget, target]);
  useEffect(() => {
    if (id) setActiveId(id);
  }, [id]);
  const closed =
    !open &&
    !action.isPending &&
    rooms.isSuccess &&
    !!activeId &&
    !list.some((r) => r.id === activeId || r.code === activeId);
  useEffect(() => {
    if (!closed) return;
    const timer = window.setTimeout(() => setActiveId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [closed, activeId]);
  function show() {
    if (!authenticated) {
      void navigate('/login?returnTo=' + encodeURIComponent(pathname + search));
      return;
    }
    if (room || active) setOpen(true);
    else action.mutate(createRoom, { onSuccess: () => setOpen(true) });
  }
  async function createRoom(peer?: string) {
    const created = await postRoom<Pick<Room, 'id' | 'code'>>('', {
      ...content,
      control: 'owner',
      replaceRoomId: active?.id,
    });
    setActiveId(null);
    replaceRoomPath(created.code);
    if (peer) await postRoom('/' + created.id + '/invite', { userId: peer });
  }
  return (
    <>
      <div className={room ? 'contents' : 'flex min-w-0 items-center gap-2'}>
        <button
          type="button"
          data-hint={
            (!room && !active && unavailable) ||
            (room || active ? 'Управление комнатой' : 'Смотреть вместе')
          }
          aria-label="Смотреть вместе"
          aria-haspopup={authenticated ? 'dialog' : undefined}
          disabled={
            action.isPending ||
            (authenticated && (rooms.isPending || (!room && !active && !!unavailable)))
          }
          onClick={show}
          className="room-action w-10"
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
            create={createRoom}
            room={room?.owner ? room : undefined}
            blocked={
              active || room ? 'Сначала завершите текущую комнату или выйдите из неё.' : unavailable
            }
          />
        )}
        {room && (
          <RoomVoice getVoiceSocket={getVoiceSocket} key={room.id} room={room} player={player}>
            {(speakers) => (
              <div className="flex gap-1">
                {room.members.slice(0, 5).map((p) => {
                  const speaking = speakers.some((s) => s.id === p.userId && s.speaking);
                  return (
                    <Link
                      to={createPublicProfilePath(p.handle)}
                      target="_blank"
                      rel="noopener"
                      key={p.userId}
                      data-speaking={speaking}
                      data-hint={p.displayName}
                      className="group relative rounded-full data-[speaking=true]:z-10 hover:z-10 hover:-translate-y-0.5 motion-safe:transition-transform focus-visible:outline-action"
                      aria-label={'Профиль ' + p.displayName + (speaking ? ', говорит' : '')}
                    >
                      <Avatar member={p} />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-0.5 rounded-full border-2 border-emerald-400 opacity-0 shadow-[0_0_10px_#34d39966] motion-safe:transition-opacity duration-300 group-data-[speaking=true]:opacity-100 group-data-[speaking=true]:duration-100"
                      />
                    </Link>
                  );
                })}
                {room.members.length > 5 && (
                  <button
                    type="button"
                    data-speaking={room.members
                      .slice(5)
                      .some((p) => speakers.some((s) => s.id === p.userId && s.speaking))}
                    className="relative size-8 rounded-full bg-surface-elevated text-caption ring-2 ring-surface data-[speaking=true]:ring-emerald-400 motion-safe:transition-shadow"
                    onClick={show}
                  >
                    +{room.members.length - 5}
                  </button>
                )}
              </div>
            )}
          </RoomVoice>
        )}
      </div>
      {!!room?.waitingFor.length && !open && <Waiting room={room} />}
      {(action.isError || rooms.isError || closed) && (
        <div className="social-enter absolute inset-x-0 top-[calc(100%+0.75rem)] z-30 mx-auto w-max max-w-[calc(100%-1.5rem)] overflow-hidden rounded-control border border-context-border shadow-overlay">
          {action.isError || rooms.isError ? (
            <Feedback compact tone="error">
              Комната недоступна
            </Feedback>
          ) : (
            <Feedback compact onDismiss={() => setActiveId(null)}>
              Комната закрыта или доступ отозван
            </Feedback>
          )}
        </div>
      )}
      {open && (
        <RoomDialog
          onLeave={() => {
            setOpen(false);
            setActiveId(null);
            if (requestedRoom) replaceRoomPath();
          }}
          room={room}
          other={room ? undefined : active}
          create={unavailable ? undefined : createRoom}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
