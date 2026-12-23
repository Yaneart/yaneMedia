import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { RequestWatch, ProfileInvite } from '@/features/rooms/RoomInvites';
import { useState } from 'react';
import { Link } from 'react-router';
import { createPublicProfilePath, createWatchlistPath } from '@/shared/routing/routes';
import { Button, Feedback, MoreIcon, Popover, PlayIcon, MoonIcon, actionLink } from '@/shared';
import BookmarksIcon from '@mingcute/react/core-regular/bookmarks';
import { CheckIcon, DownIcon } from '@/shared/ui/Icons';
import { useFriendAction, type Person } from '@/features/friends/useFriends';

export function FriendPresence({ person }: { person?: Person }) {
  if (person?.status !== 'friends' || person.online === undefined) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-caption font-medium text-text-secondary">
      {person.online ? (
        <span aria-hidden className="mx-1 size-2 rounded-full bg-success ring-4 ring-success/10" />
      ) : (
        <MoonIcon aria-hidden className="size-4" />
      )}
      {person.online ? 'В сети' : 'Не в сети'}
    </span>
  );
}

export function WatchingActivity({ person }: { person: Person }) {
  if (person.status !== 'friends' || !person.watching) return null;
  return (
    <div className="social-enter mb-3 flex flex-col gap-3 rounded-control border border-watermark/25 bg-linear-to-r from-watermark/20 to-watermark/5 p-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-full bg-watermark/20 text-accent-text"
        >
          <PlayIcon className="size-5" />
        </span>
        <div className="min-w-0">
          <span className="text-caption font-medium text-accent-text">Сейчас смотрит</span>
          <bdi className="block font-semibold wrap-anywhere text-text-primary">
            {person.watching}
          </bdi>
        </div>
      </div>
      {!SERVER_TORRENT_ENABLED && person.watchId && (
        <div className="sm:w-52 sm:shrink-0">
          <RequestWatch key={person.watchId} userId={person.userId} watchId={person.watchId} />
        </div>
      )}
    </div>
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
  const requestId =
    !SERVER_TORRENT_ENABLED && isFriend && !inProfile && person.watching && person.watchId;
  const listPath = createWatchlistPath(handle);
  return (
    <div className="min-w-0 max-w-full space-y-3">
      <fieldset
        aria-label={`Дружба с @${handle}`}
        disabled={mutation.isPending}
        className={`flex min-w-0 flex-wrap items-center gap-2 disabled:opacity-60 max-sm:[&>button]:min-h-11 ${inProfile ? '' : '[&>button]:min-h-11 [&>button]:flex-1 [&>button]:px-2'}`}
      >
        {requestId ? (
          <RequestWatch key={requestId} userId={userId} watchId={requestId} />
        ) : (
          !SERVER_TORRENT_ENABLED &&
          isFriend && (
            <Link className={actionLink.subtle + ' grow max-sm:px-2'} to={listPath}>
              <BookmarksIcon aria-hidden className="size-5" /> Общий список
            </Link>
          )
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
                    {requestId && (
                      <Link className={actionLink.text} to={listPath}>
                        Общий список
                      </Link>
                    )}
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
