import { parseRoomInvite } from '@/shared/routing/linkIds';
import { useEffect, useState, type ReactNode } from 'react';
import ClockIcon from '@mingcute/react/core-regular/clock';
import { createPublicProfilePath } from '@/shared/routing/routes';
import { getWatchPosterSrcSet, type MediaSummary } from '@/entities/media';
import { CheckIcon, MoviesIcon, PlayIcon } from '@/shared/ui/Icons';
import { useLocation, useNavigate, Link } from 'react-router';
import { Button, ConfirmDialog, Feedback, YaneMark, actionLink } from '@/shared';
import {
  postRoom,
  roomDetails,
  roomLabel,
  roomPath,
  useRoomAction,
  useRooms,
  type WatchRequest,
  type Invitation,
  type Room,
  type RoomTarget,
} from './useRooms';

export function RequestWatch({ userId, watchId }: { userId: string; watchId: string }) {
  const action = useRoomAction();
  const rooms = useRooms();
  const sent = rooms.data?.requested?.includes(watchId);
  return (
    <div className="min-w-0 flex-1">
      <Button
        size="custom"
        className="min-h-11 w-full px-2 text-sm"
        data-hint="Запросить совместный просмотр"
        disabled={action.isPending || sent}
        onClick={() => action.mutate(() => postRoom('/requests', { userId, watchId }))}
      >
        {sent ? 'Запрос отправлен' : action.isPending ? 'Отправляем…' : 'Запросить вход'}
      </Button>
      {action.isError && (
        <Feedback compact tone="error">
          Запрос недоступен. Для входа нужна дружба с владельцем комнаты.
        </Feedback>
      )}
    </div>
  );
}

function useRemainingSeconds(expiresAt: number, open: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= expiresAt) window.clearInterval(timer);
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, [open, expiresAt]);
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

function Countdown({ expiresAt, seconds }: { expiresAt: number; seconds: number }) {
  const label = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  return (
    <time
      role="timer"
      dateTime={new Date(expiresAt).toISOString()}
      data-hint={'До ' + new Date(expiresAt).toLocaleTimeString('ru')}
      className={`flex shrink-0 items-center gap-1 tabular-nums motion-safe:transition-colors ${seconds <= 60 ? 'text-error' : 'text-text-secondary'}`}
    >
      <ClockIcon className="size-4" aria-hidden />
      {seconds ? label : 'Истекло'}
    </time>
  );
}

type NoticeOptions = { open?: boolean; onClose: () => void };

function WatchCard({
  item,
  media,
  open = true,
  onClose,
  children,
}: NoticeOptions & {
  item: Invitation | WatchRequest;
  media?: MediaSummary;
  children: ReactNode;
}) {
  const invite = 'invitationId' in item;
  const { sender, expiresAt } = item;
  const seconds = useRemainingSeconds(expiresAt, open);
  const details = invite ? roomDetails(item) : '';
  const [failedPoster, setFailedPoster] = useState<string>();
  const poster = media?.poster?.url !== failedPoster ? media?.poster : undefined;
  const image = poster && { src: poster.url, srcSet: getWatchPosterSrcSet(poster), sizes: '5rem' };
  return (
    <article className="notice-card room-notice relative isolate space-y-3 max-[360px]:p-3">
      {image && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 mb-0 overflow-hidden rounded-[inherit]"
        >
          <img {...image} loading="lazy" alt="" className="room-notice-glow" />
        </div>
      )}
      <header className="flex items-center justify-between gap-2 text-caption">
        <span className="flex items-center gap-1.5 font-semibold text-accent-text">
          <MoviesIcon aria-hidden className="size-4 shrink-0" />
          {invite ? 'Приглашение' : 'Запрос на вход'}
        </span>
        <Countdown expiresAt={expiresAt} seconds={seconds} />
      </header>
      <div className="flex items-center gap-3">
        {invite && (
          <div
            aria-hidden
            className="relative grid aspect-2/3 w-16 shrink-0 place-items-center overflow-hidden rounded-control bg-watermark/10 text-accent-text min-[380px]:w-18"
          >
            <YaneMark className="w-10 -rotate-12 opacity-60" />
            {poster && (
              <img
                alt=""
                className="absolute inset-0 size-full object-cover"
                {...image}
                loading="lazy"
                onError={() => setFailedPoster(poster.url)}
              />
            )}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h3
            className="line-clamp-3 text-lg leading-tight font-bold text-balance"
            data-hint={item.title}
          >
            <bdi>{item.title}</bdi>
          </h3>
          {details && <p className="mt-1 text-caption text-text-secondary">{details}</p>}
          <Link
            to={createPublicProfilePath(sender.handle)}
            onClick={(event) => {
              if (
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.shiftKey &&
                event.button === 0
              )
                onClose();
            }}
            className="mt-2 flex min-h-11 w-fit max-w-full items-center gap-2 rounded-control hover:text-accent-text focus-visible:outline-2 focus-visible:outline-action motion-safe:transition-colors"
          >
            <span
              aria-hidden
              className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 font-semibold text-accent-text"
            >
              {sender.avatarUrl ? (
                <img alt="" src={sender.avatarUrl} className="size-full object-cover" />
              ) : (
                Array.from(sender.displayName)[0]
              )}
            </span>
            <div className="min-w-0 leading-snug">
              <p className="truncate font-semibold" data-hint={sender.displayName}>
                {sender.displayName}
              </p>
              <p className="truncate text-caption text-text-secondary">@{sender.handle}</p>
            </div>
          </Link>
        </div>
      </div>
      {seconds > 0 ? (
        children
      ) : (
        <p className="grid min-h-11 items-center text-caption text-text-secondary">
          {invite ? 'Приглашение больше не действует.' : 'Время ответа на запрос истекло.'}
        </p>
      )}
    </article>
  );
}

function WatchActions({
  label,
  pending,
  accept,
  decline,
  invite = false,
}: {
  label: string;
  pending: boolean;
  accept: () => void;
  decline: () => void;
  invite?: boolean;
}) {
  const Icon = invite ? PlayIcon : CheckIcon;
  return (
    <fieldset disabled={pending} className="grid min-w-0 grid-cols-[1fr_auto] gap-2">
      <Button
        size="custom"
        className={`min-h-11 px-2 text-sm ${invite ? 'room-join-button hover:bg-accent-text hover:opacity-100! hover:shadow-md hover:shadow-watermark/25 focus-visible:bg-accent-text' : ''}`}
        onClick={accept}
      >
        <Icon aria-hidden className="hidden size-4 min-[360px]:block" />
        {label}
      </Button>
      <Button
        size="custom"
        className="min-h-11 border border-text-primary/15 bg-text-primary/5 px-3 text-sm hover:border-error/40 hover:bg-error/10 hover:text-error focus-visible:text-error"
        variant="bare"
        onClick={decline}
      >
        Отклонить
      </Button>
    </fieldset>
  );
}

export function WatchNotice({ item, open, onClose }: NoticeOptions & { item: WatchRequest }) {
  const action = useRoomAction();
  function answer(choice: 'approve' | 'reject') {
    action.mutate(() => postRoom('/requests/' + item.id + '/' + choice));
  }
  return (
    <WatchCard item={item} open={open} onClose={onClose}>
      <p className="text-caption text-text-secondary">
        {item.existing
          ? 'Хочет присоединиться к просмотру в вашей комнате.'
          : 'Хочет смотреть вместе. При согласии создадим комнату и отправим приглашение.'}
      </p>
      <WatchActions
        pending={action.isPending}
        label={item.existing ? 'Пригласить' : 'Создать комнату'}
        accept={() => answer('approve')}
        decline={() => answer('reject')}
      />
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось ответить. Проверьте, актуален ли запрос.
        </Feedback>
      )}
    </WatchCard>
  );
}

function useAnswer(id: string, invitationId: string, onClose: () => void) {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const action = useRoomAction();
  const rooms = useRooms();
  const active = rooms.data?.rooms.find((r) => r.id !== id);
  const warning =
    active &&
    (active.owner
      ? 'Текущая комната «' + active.title + '» закроется для всех.'
      : 'Вы выйдете из комнаты «' + active.title + '».');
  function answer(join: boolean) {
    action.mutate(async () => {
      if (join) {
        const room = await postRoom<RoomTarget>('/' + id + '/join', {
          invitationId,
          replaceRoomId: active?.id,
        });
        onClose();
        void navigate(roomPath(room), { replace: hash.startsWith('#join=') });
      } else await postRoom('/' + id + '/decline', { invitationId });
    });
  }
  return {
    answer,
    active,
    warning,
    loading: rooms.isLoading,
    pending: action.isPending,
    error: action.isError
      ? 'Приглашение недоступно. Проверьте связь или попросите новую ссылку.'
      : undefined,
  };
}

export function RoomLink({ authenticated }: { authenticated: boolean }) {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const match = parseRoomInvite(hash);
  const { answer, pending, error, warning, loading } = useAnswer(
    match?.room ?? '',
    match?.invitation ?? '',
    () => {},
  );
  if (!match) return null;
  return (
    <ConfirmDialog
      title="Смотреть вместе"
      confirmVariant="primary"
      confirmLabel={authenticated ? 'Присоединиться' : 'Войти'}
      pending={pending || loading}
      error={error}
      onCancel={() => void navigate({ hash: '' }, { replace: true })}
      onConfirm={() =>
        authenticated
          ? answer(true)
          : void navigate('/login?returnTo=' + encodeURIComponent('/' + hash))
      }
    >
      {warning ?? 'Войти в комнату по ссылке могут только друзья владельца.'}
    </ConfirmDialog>
  );
}

export function RoomNotice({
  item,
  media,
  open,
  onClose,
}: NoticeOptions & {
  item: Invitation;
  media?: MediaSummary;
}) {
  const { answer, active, pending, error, warning, loading } = useAnswer(
    item.id,
    item.invitationId,
    onClose,
  );
  const [switchFrom, setSwitchFrom] = useState<string>();
  const confirming = active && switchFrom === active.id;
  return (
    <WatchCard item={item} media={media} open={open} onClose={onClose}>
      <WatchActions
        invite
        pending={pending || loading}
        label="Смотреть вместе"
        accept={() => (active ? setSwitchFrom(active.id) : answer(true))}
        decline={() => answer(false)}
      />
      {confirming ? (
        <ConfirmDialog
          title="Сменить комнату?"
          confirmLabel="Перейти"
          confirmVariant={active.owner ? 'danger' : 'primary'}
          pending={pending}
          error={error}
          onCancel={() => setSwitchFrom(undefined)}
          onConfirm={() => answer(true)}
        >
          {warning} Вы перейдёте в комнату «<bdi>{item.title}</bdi>».
        </ConfirmDialog>
      ) : (
        error && (
          <Feedback compact tone="error">
            {error}
          </Feedback>
        )
      )}
    </WatchCard>
  );
}

export function InviteButton({ room, userId }: { room: Room; userId: string }) {
  const action = useRoomAction();
  const member = room.members.some((p) => p.userId === userId);
  const sent = room.sent?.includes(userId);
  const outcome = room.outcomes?.[userId];
  return (
    <div className="min-w-0 text-sm">
      <Button
        size="small"
        variant={sent || member ? 'ghost' : 'bare'}
        className={
          sent || member ? undefined : 'bg-watermark/10 text-accent-text hover:bg-watermark/20'
        }
        disabled={member || sent || action.isPending}
        onClick={() => action.mutate(() => postRoom('/' + room.id + '/invite', { userId }))}
      >
        {member ? 'В комнате' : sent ? 'Отправлено' : 'Пригласить'}
      </Button>
      {action.isError ? (
        <p role="alert">Не удалось пригласить</p>
      ) : (
        outcome && (
          <p className="text-caption text-text-secondary">
            {{ declined: 'Отклонено', expired: 'Срок истёк', unavailable: 'Недоступно' }[outcome]}
          </p>
        )
      )}
    </div>
  );
}

export function ProfileInvite({ userId }: { userId: string }) {
  const rooms = useRooms();
  const room = rooms.data?.rooms.find((r) => r.owner);
  if (rooms.isPending) return <span>Проверяем комнату…</span>;
  if (rooms.isError)
    return (
      <Button size="small" onClick={() => void rooms.refetch()}>
        Повторить загрузку комнаты
      </Button>
    );
  return room ? (
    <div className="grid justify-items-center gap-1 text-sm wrap-anywhere">
      <Link to={roomPath(room)} className={actionLink.text}>
        {roomLabel(room)}
      </Link>
      <InviteButton room={room} userId={userId} />
    </div>
  ) : (
    <Link to="/search" className={actionLink.text}>
      Выбрать фильм или сериал
    </Link>
  );
}
