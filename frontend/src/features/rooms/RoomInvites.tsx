import { useLocation, useNavigate, Link } from 'react-router';
import { Button, ConfirmDialog, Feedback, actionLink } from '@/shared';
import {
  postRoom,
  roomLabel,
  roomPath,
  useRoomAction,
  useRooms,
  type Invitation,
  type Room,
  type RoomTarget,
} from './useRooms';

function useAnswer(id: string, invitationId: string, onClose: () => void) {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const action = useRoomAction();
  function answer(join: boolean) {
    action.mutate(async () => {
      if (join) {
        const room = await postRoom<RoomTarget>('/' + id + '/join', { invitationId });
        onClose();
        void navigate(roomPath(room), { replace: hash.startsWith('#join=') });
      } else await postRoom('/' + id + '/decline', { invitationId });
    });
  }
  return {
    answer,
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
  const { answer, pending, error } = useAnswer(match?.[1] ?? '', match?.[2] ?? '', () => {});
  if (!match) return null;
  return (
    <ConfirmDialog
      title="Смотреть вместе"
      confirmVariant="primary"
      confirmLabel={authenticated ? 'Присоединиться' : 'Войти'}
      pending={pending}
      error={error}
      onCancel={() => void navigate({ hash: '' }, { replace: true })}
      onConfirm={() =>
        authenticated
          ? answer(true)
          : void navigate('/login?returnTo=' + encodeURIComponent('/' + hash))
      }
    >
      Войти в комнату по ссылке могут только друзья владельца.
    </ConfirmDialog>
  );
}

export function RoomNotice({ item, onClose }: { item: Invitation; onClose: () => void }) {
  const { answer, pending, error } = useAnswer(item.id, item.invitationId, onClose);
  return (
    <article className="space-y-2 rounded-control border border-context-border bg-surface p-3 text-sm wrap-anywhere">
      <p>
        <strong>
          {item.sender.displayName} (@{item.sender.handle})
        </strong>{' '}
        приглашает смотреть вместе
      </p>
      <p className="text-text-secondary">{roomLabel(item)}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="small" disabled={pending} onClick={() => answer(true)}>
          Присоединиться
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
        variant={sent || member ? 'subtle' : 'primary'}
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
      Смотреть вместе · выбрать фильм или серию
    </Link>
  );
}
