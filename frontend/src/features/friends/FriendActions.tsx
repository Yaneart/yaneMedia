import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { RequestWatch, ProfileInvite } from '@/features/rooms/RoomInvites';
import { useState } from 'react';
import { Link } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { Button, Feedback, MoreIcon, actionLink } from '@/shared';
import { CheckIcon } from '@/shared/ui/Icons';
import { useFriendAction, type Person } from './useFriends';

export function FriendActions({
  person,
  inProfile = false,
}: {
  person: Person;
  inProfile?: boolean;
}) {
  const { userId, status, handle } = person;
  const mutation = useFriendAction(userId);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<'remove' | 'block'>();
  const close = () => {
    setOpen(false);
    setConfirm(undefined);
  };
  const run = mutation.mutate;
  const isFriend = status === 'friends';
  return (
    <div className="min-w-0 space-y-2">
      {!SERVER_TORRENT_ENABLED && isFriend && (
        <Link className={actionLink.text} to={'/profile?tab=friends&with=' + userId}>
          Посмотреть вместе
        </Link>
      )}
      {isFriend && person.online !== undefined && (
        <span className="flex items-center gap-1.5 text-caption text-text-secondary">
          <span
            aria-hidden="true"
            className={
              person.online
                ? 'size-2 rounded-full bg-success'
                : 'size-2 rounded-full bg-text-secondary/50'
            }
          />
          {person.online ? 'В сети' : 'Не в сети'}
        </span>
      )}
      {isFriend && person.watching && (
        <>
          <p className="text-caption text-text-secondary [overflow-wrap:anywhere]">
            Смотрит «<bdi>{person.watching}</bdi>»
          </p>
          {!SERVER_TORRENT_ENABLED && person.watchId && (
            <RequestWatch key={person.watchId} userId={userId} watchId={person.watchId} />
          )}
        </>
      )}
      <fieldset
        aria-label={`Дружба с @${handle}`}
        disabled={mutation.isPending}
        className="flex min-w-0 flex-wrap items-center gap-2 disabled:opacity-60"
      >
        {status === 'unavailable' && (
          <span className="text-sm text-text-secondary">Заявки недоступны</span>
        )}
        {status === 'none' && (
          <Button size="small" onClick={() => run('request')}>
            Добавить в друзья
          </Button>
        )}
        {status === 'outgoing' && (
          <Button size="small" variant="subtle" onClick={() => run('cancel')}>
            Отменить заявку
          </Button>
        )}
        {status === 'incoming' && (
          <>
            <Button size="small" onClick={() => run('accept')}>
              Принять
            </Button>
            <Button size="small" variant="subtle" onClick={() => run('decline')}>
              Отклонить
            </Button>
          </>
        )}
        {status === 'blocked' ? (
          <Button size="small" variant="subtle" onClick={() => run('unblock')}>
            Разблокировать
          </Button>
        ) : (
          <Button
            size="small"
            variant={isFriend ? 'subtle' : 'ghost'}
            iconOnly={!isFriend}
            aria-label={isFriend ? undefined : `Действия с @${handle}`}
            aria-expanded={open}
            onClick={() => (open ? close() : setOpen(true))}
          >
            {isFriend && (
              <>
                <CheckIcon aria-hidden="true" className="size-4" />В друзьях
              </>
            )}
            <MoreIcon aria-hidden="true" className="size-4" />
          </Button>
        )}
        {open && (
          <div className="grid w-full gap-1 rounded-control border border-context-border bg-surface p-2">
            {confirm ? (
              <>
                <p className="max-w-60 text-sm text-text-secondary wrap-anywhere">
                  {confirm === 'remove'
                    ? `Удалить @${handle} из друзей?`
                    : `Заблокировать @${handle}? Дружба и заявки будут отменены.`}
                </p>
                <Button
                  size="small"
                  variant="subtle"
                  onClick={() => {
                    run(confirm);
                    close();
                  }}
                >
                  Подтвердить
                </Button>
                <Button size="small" variant="text" onClick={close}>
                  Отмена
                </Button>
              </>
            ) : (
              <>
                {!SERVER_TORRENT_ENABLED && isFriend && <ProfileInvite userId={userId} />}
                {!inProfile && (
                  <Link className={actionLink.text} to={createPublicProfilePath(handle)}>
                    Открыть профиль
                  </Link>
                )}
                {isFriend && (
                  <Button size="small" variant="text" onClick={() => setConfirm('remove')}>
                    Удалить из друзей
                  </Button>
                )}
                <Button size="small" variant="danger" onClick={() => setConfirm('block')}>
                  Заблокировать
                </Button>
              </>
            )}
          </div>
        )}
      </fieldset>
      {mutation.isError && (
        <Feedback compact tone="error" onDismiss={mutation.reset}>
          Действие недоступно. Проверьте состояние заявки и повторите попытку.
        </Feedback>
      )}
    </div>
  );
}
