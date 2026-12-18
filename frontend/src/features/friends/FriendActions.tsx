import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { RequestWatch, ProfileInvite } from '@/features/rooms/RoomInvites';
import { useState } from 'react';
import { Link } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { Button, Feedback, MoreIcon, Popover, PlayIcon, MoonIcon, actionLink } from '@/shared';
import { CheckIcon, DownIcon } from '@/shared/ui/Icons';
import { useFriendAction, type Person } from './useFriends';

export function FriendPresence({ person }: { person?: Person }) {
  if (person?.status !== 'friends' || person.online === undefined) return null;
  return (
    <span
      className={
        'inline-flex shrink-0 items-center gap-1.5 rounded-full bg-watermark/10 px-2.5 py-1 text-caption font-medium whitespace-nowrap ' +
        (person.online ? 'text-accent-text' : 'text-text-secondary')
      }
    >
      {person.online ? (
        <span aria-hidden className="flex h-4 items-center gap-0.5">
          {[7, 14, 10, 5].map((h) => (
            <span key={h} style={{ height: h }} className="w-0.5 rounded-full bg-current" />
          ))}
        </span>
      ) : (
        <MoonIcon aria-hidden className="size-4" />
      )}
      {person.online ? 'В сети' : 'Не в сети'}
    </span>
  );
}

export function FriendActions({
  person,
  inProfile = false,
}: {
  person: Person;
  inProfile?: boolean;
}) {
  const { userId, status, handle } = person;
  const mutation = useFriendAction(userId);
  const [confirm, setConfirm] = useState<'remove' | 'block'>();
  const run = mutation.mutate;
  const isFriend = status === 'friends';
  return (
    <div className="min-w-0 max-w-full space-y-3 lg:max-w-md">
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
        className={`flex min-w-0 flex-wrap items-center gap-2 disabled:opacity-60 max-sm:[&>button]:min-h-11 ${inProfile ? '' : '[&>button]:min-h-11 [&>button]:flex-1 [&>button]:px-2'}`}
      >
        {!SERVER_TORRENT_ENABLED && isFriend && (
          <Link
            className={actionLink.primary + ' grow max-sm:px-2'}
            to={'/profile?tab=friends&with=' + userId}
          >
            <PlayIcon aria-hidden className="size-4" /> Смотреть вместе
          </Link>
        )}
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
          <Popover
            triggerLabel={inProfile && isFriend ? 'В друзьях' : 'Действия с @' + handle}
            triggerSize={inProfile && isFriend ? 'custom' : 'medium'}
            triggerClassName={inProfile && isFriend ? 'min-h-11 px-3 text-sm max-sm:px-2' : ''}
            triggerVariant="subtle"
            restoreFocusOnClose
            focusPanelOnOpen
            onOpenChange={() => setConfirm(undefined)}
            trigger={
              inProfile && isFriend ? (
                <>
                  <CheckIcon aria-hidden className="hidden size-4 sm:block" />В друзьях
                  <DownIcon aria-hidden className="size-4" />
                </>
              ) : (
                <MoreIcon aria-hidden className="size-5" />
              )
            }
            panelClassName="grid w-64 max-w-[calc(100vw-2rem)] max-h-[80dvh] overflow-y-auto gap-1 rounded-overlay bg-popover p-2 social-enter [&_button]:min-h-11 [&_button]:hover:bg-watermark/10 [&_a]:hover:bg-watermark/10"
          >
            {(close) => (
              <>
                {confirm ? (
                  <>
                    <p className="p-2 text-sm text-text-secondary wrap-anywhere">
                      {confirm === 'remove'
                        ? `Удалить @${handle} из друзей?`
                        : `Заблокировать @${handle}? Дружба и заявки будут отменены.`}
                    </p>
                    <Button
                      size="small"
                      variant="danger"
                      className="text-error!"
                      onClick={() => {
                        run(confirm);
                        close();
                      }}
                    >
                      Подтвердить
                    </Button>
                    <Button size="small" variant="text" autoFocus onClick={close}>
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
                    <Button
                      size="small"
                      className="text-error!"
                      variant="danger"
                      onClick={() => setConfirm('block')}
                    >
                      Заблокировать
                    </Button>
                  </>
                )}
              </>
            )}
          </Popover>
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
