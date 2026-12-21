import { NoticeSender } from '@/shared/ui/Notification';
import { useLocation, useNavigate, Link } from 'react-router';
import { Button, ConfirmDialog, Feedback, actionLink } from '@/shared';
import {
  postRoom,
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
        title="Запросить совместный просмотр"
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

export function WatchNotice({ item }: { item: WatchRequest }) {
  const action = useRoomAction();
  function answer(choice: 'approve' | 'reject') {
    action.mutate(() => postRoom('/requests/' + item.id + '/' + choice));
  }
  return (
    <section className="notice-card space-y-3">
      <NoticeSender sender={item.sender} />
      <p>
        Хочет смотреть «<bdi>{item.title}</bdi>» вместе с вами.
      </p>
      <p className="text-caption text-text-secondary">
        {item.existing
          ? 'Отправить приглашение в комнату?'
          : 'Создать комнату и отправить приглашение?'}{' '}
        До {new Date(item.expiresAt).toLocaleTimeString('ru')}.
      </p>
      <fieldset disabled={action.isPending} className="grid grid-cols-2 gap-2 [&>button]:min-h-11">
        <Button size="small" onClick={() => answer('approve')}>
          Разрешить
        </Button>
        <Button size="small" variant="subtle" onClick={() => answer('reject')}>
          Отклонить
        </Button>
      </fieldset>
      {action.isError && (
        <Feedback compact tone="error">
          Не удалось ответить. Проверьте, актуален ли запрос.
        </Feedback>
      )}
    </section>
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
  const match = /^#join=([a-f0-9-]{36})\.([a-f0-9-]{36})$/.exec(hash);
  const { answer, pending, error, warning, loading } = useAnswer(
    match?.[1] ?? '',
    match?.[2] ?? '',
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

export function RoomNotice({ item, onClose }: { item: Invitation; onClose: () => void }) {
  const { answer, pending, error, warning, loading } = useAnswer(
    item.id,
    item.invitationId,
    onClose,
  );
  return (
    <article className="notice-card space-y-3">
      <NoticeSender sender={item.sender} />
      <div className="rounded-control bg-watermark/10 p-3">
        <p className="text-caption text-text-secondary">Приглашает смотреть вместе</p>
        <p className="mt-1 font-semibold wrap-anywhere">{roomLabel(item)}</p>
      </div>
      {warning && <p className="text-caption text-text-secondary">{warning}</p>}
      <div className="flex flex-wrap gap-2 [&>button]:min-h-11 [&>button]:grow">
        <Button size="small" disabled={pending || loading} onClick={() => answer(true)}>
          {warning ? 'Перейти в комнату' : 'Присоединиться'}
        </Button>
        <Button size="small" variant="subtle" disabled={pending} onClick={() => answer(false)}>
          Отклонить
        </Button>
      </div>
      {error && (
        <Feedback compact tone="error">
          {error}
        </Feedback>
      )}
    </article>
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
        variant={sent || member ? 'ghost' : 'subtle'}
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
