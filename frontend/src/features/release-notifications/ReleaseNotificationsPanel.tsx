import { shortId } from '@/shared/routing/linkIds';
import { NoticeSender } from '@/shared/ui/Notification';
import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { RoomNotice, WatchNotice } from '@/features/rooms/RoomInvites';
import { useRooms, type Invitation, type WatchRequest } from '@/features/rooms/useRooms';
import { useMutation } from '@tanstack/react-query';
import BellIcon from '@mingcute/react/core-regular/notification';
import { type MouseEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { useCommentReplies } from './useCommentReplies';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import { Link, createPath, useLocation, useNavigate } from 'react-router';
import {
  useFriends,
  useFriendAction,
  useFriendSettings,
  type FriendNotice,
  type useFriendInbox,
} from '@/features/friends/useFriends';
import { MediaLink, useMediaSummaryResolution } from '@/entities/media';
import { mapMediaArtwork } from '@/entities/media/api/mapMediaSummary';
import { Button, DeleteIcon, Feedback, Skeleton, YaneMark } from '@/shared';
import { CheckIcon } from '@/shared/ui/Icons';
import {
  clearReleaseNotifications,
  markReleaseNotificationRead,
  undoReleaseNotificationClear,
  type ReleaseNotification,
} from './api';
import { useReleaseInbox } from './useReleaseInbox';
import { useInboxSync } from './useInboxSync';
import './release-notifications.css';

function noticeKey(item: Invitation | WatchRequest) {
  return 'invitationId' in item ? item.invitationId : item.id;
}

// A socket refresh can remove a card before its mutation finishes.
function useRoomRows(data: ReturnType<typeof useRooms>['data'], open: boolean) {
  const items = useMemo(
    () => [...(data?.requests ?? []), ...(data?.invitations ?? [])],
    [data?.requests, data?.invitations],
  );
  const [previous, setPrevious] = useState(items);
  const keys = new Set(items.map(noticeKey));
  const rows = items.map((item) => ({ item, leaving: false }));
  if (open)
    previous.forEach((item, index) => {
      if (!keys.has(noticeKey(item))) rows.splice(index, 0, { item, leaving: true });
    });
  const leaving = rows.length > items.length;
  useEffect(() => {
    if (!leaving || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPrevious(items);
      return;
    }
    const timer = window.setTimeout(() => setPrevious(items), 240);
    return () => window.clearTimeout(timer);
  }, [items, leaving]);
  return rows;
}

const fullDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long' });
const time = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short' });
const dateOfRelease = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

const watermarkPositions = [
  'left-[39%] top-[6%] size-11 rotate-[34deg]',
  'left-[88%] top-[8%] size-13 rotate-[14deg]',
  'left-[11%] top-[10%] size-13 -rotate-[35deg]',
  'left-[36%] top-[17%] size-10 rotate-[14deg]',
  'left-[61%] top-[19%] size-11 -rotate-[35deg]',
  'left-[84%] top-[22%] size-10 -rotate-[16deg]',
  'left-[26%] top-[27%] size-10 rotate-[14deg]',
  'left-[89%] top-[30%] size-10 rotate-[143deg]',
  'left-[62%] top-[33%] size-10 -rotate-[16deg]',
  'left-[12%] top-[36%] size-10 rotate-[127deg]',
  'left-[83%] top-[39%] size-11 rotate-[34deg]',
  'left-[22%] top-[44%] size-12 rotate-[14deg]',
  'left-[54%] top-[45%] size-11 -rotate-[35deg]',
  'left-[85%] top-[48%] size-10 -rotate-[35deg]',
  'left-[42%] top-[53%] size-13 rotate-[14deg]',
  'left-[17%] top-[55%] size-13 -rotate-[35deg]',
  'left-[78%] top-[60%] size-13 rotate-[14deg]',
  'left-[15%] top-[65%] size-12 -rotate-[35deg]',
  'left-[55%] top-[67%] size-12 rotate-[14deg]',
  'left-[78%] top-[72%] size-12 rotate-[127deg]',
  'left-[24%] top-[76%] size-12 rotate-[154deg]',
  'left-[42%] top-[84%] size-11 rotate-[143deg]',
  'left-[66%] top-[84%] size-10 rotate-[23deg]',
  'left-[17%] top-[87%] size-12 -rotate-[35deg]',
  'left-[87%] top-[88%] size-13 -rotate-[24deg]',
  'left-[59%] top-[94%] size-12 -rotate-[35deg]',
];

function groupNotifications(items: ReleaseNotification[]) {
  const now = new Date();
  const today = now.toDateString();
  now.setDate(now.getDate() - 1);
  const yesterday = now.toDateString();
  const groups = new Map<string, { label: string; items: ReleaseNotification[] }>();
  for (const item of items) {
    const date = new Date(item.createdAt);
    const day = date.toDateString();
    const group = groups.get(day);
    if (group) group.items.push(item);
    else
      groups.set(day, {
        label: day === today ? 'Сегодня' : day === yesterday ? 'Вчера' : fullDate.format(date),
        items: [item],
      });
  }
  return [...groups.entries()];
}

function NoticeTime({ date, read }: { date: string; read: boolean }) {
  const received = new Date(date);
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap pt-0.5 text-caption text-text-secondary">
      {!read && (
        <span className="size-1.5 rounded-full bg-action" role="img" aria-label="Непрочитанное" />
      )}
      <time dateTime={date} data-hint={`${fullDate.format(received)}, ${time.format(received)}`}>
        {time.format(received)}
      </time>
    </span>
  );
}
function NotificationRow({
  item,
  onClick,
}: {
  item: ReleaseNotification;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const message =
    item.event === 'movie-soon'
      ? 'Премьера через 3 дня'
      : item.event === 'movie-today'
        ? 'Сегодня премьера'
        : `Завтра выйдет ${item.episode}-я серия${item.season ? ` ${item.season}-го сезона` : ''}`;

  return (
    <li className="release-notification-row">
      <MediaLink
        mediaRef={item.slug || item.mediaRef}
        onClick={onClick}
        data-read={!!item.readAt}
        className="notice-card grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 hover:border-watermark/50 focus-visible:outline-2 focus-visible:outline-action"
      >
        <span className="grid aspect-2/3 w-12 place-items-center overflow-hidden rounded-control bg-surface-elevated text-accent-text">
          {item.posterUrl && failedPoster !== item.posterUrl ? (
            <img
              alt=""
              src={mapMediaArtwork({ url: item.posterUrl }).url}
              loading="lazy"
              className="size-full object-cover"
              onError={() => setFailedPoster(item.posterUrl)}
            />
          ) : (
            <BellIcon aria-hidden="true" className="size-5" />
          )}
        </span>
        <span className="min-w-0 self-center">
          <span className="block wrap-anywhere text-base font-semibold text-text-primary">
            {item.title}
          </span>
          <span className="mt-0.5 block text-caption text-text-secondary">{message}</span>
          <time dateTime={item.releaseDate} className="mt-1 block text-caption text-accent-text">
            {dateOfRelease.format(new Date(item.releaseDate))}
          </time>
        </span>
        <NoticeTime date={item.createdAt} read={!!item.readAt} />
      </MediaLink>
    </li>
  );
}

function FriendNotification({ item, avatar }: { item: FriendNotice; avatar?: string | null }) {
  const action = useFriendAction(item.userId, item.id);
  const read = useFriendSettings();
  const date = item.acceptedAt ?? item.requestedAt;
  return (
    <li className="notice-card space-y-2 p-3" data-read={item.read}>
      <NoticeSender
        sender={{ ...item, avatarUrl: avatar }}
        time={<NoticeTime date={date} read={item.read} />}
      />
      {item.acceptedAt && <p className="text-text-secondary">Заявка принята. Теперь вы друзья.</p>}
      {item.acceptedAt ? (
        <Button
          variant="subtle"
          size="small"
          disabled={read.isPending}
          onClick={() => read.mutate({ ids: [item.id] })}
        >
          Понятно
        </Button>
      ) : (
        <fieldset disabled={action.isPending} className="grid min-w-0 grid-cols-2 gap-2">
          <Button size="small" onClick={() => action.mutate('accept')}>
            Принять
          </Button>
          <Button size="small" variant="subtle" onClick={() => action.mutate('decline')}>
            Отклонить
          </Button>
        </fieldset>
      )}
      {(action.isError || read.isError) && (
        <Feedback compact tone="error">
          Не удалось обновить уведомление.
        </Feedback>
      )}
    </li>
  );
}

export function ReleaseNotificationsPanel({
  inbox,
  replies,
  friends,
  open,
  onClose,
}: {
  replies: ReturnType<typeof useCommentReplies>;
  inbox: ReturnType<typeof useReleaseInbox>;
  friends: ReturnType<typeof useFriendInbox>;
  open: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const location = useLocation();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const backdropPressed = useRef(false);
  const destination = useRef<string | null>(null);
  const [undoToken, setUndoToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { refetch } = inbox;
  const refreshReleases = useInboxSync('releases', refetch);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      if (!element.open) {
        element.showModal();
        heading.current?.focus();
      }
      return;
    }
    if (!element.open) return;

    const animations = element.getAnimations();
    if (!animations.length) {
      element.close();
      return;
    }

    // Keep the dialog in the top layer until the exit transition finishes.
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled && element.open) element.close();
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!undoToken) return;
    const timer = window.setTimeout(() => setUndoToken(null), 25_000);
    return () => window.clearTimeout(timer);
  }, [undoToken]);

  const read = useMutation({
    mutationFn: markReleaseNotificationRead,
    onSuccess: refreshReleases,
    onError: () => setError('Не удалось отметить уведомления прочитанными.'),
  });
  const clear = useMutation({
    mutationFn: clearReleaseNotifications,
    onSuccess: async ({ token }) => {
      setUndoToken(token);
      await refreshReleases();
    },
    onError: () => setError('Не удалось очистить уведомления.'),
  });
  const undo = useMutation({
    mutationFn: undoReleaseNotificationClear,
    onSuccess: async () => {
      setUndoToken(null);
      await refreshReleases();
    },
    onError: () => setError('Не удалось восстановить уведомления.'),
  });

  const pages = inbox.data?.pages ?? [];
  const groups = groupNotifications(pages.flatMap((page) => page.items));
  const notices = friends.data?.items ?? [];
  const directory = useFriends(open && notices.length ? undefined : []);
  const avatars = new Map(directory.data?.map((p) => [p.userId, p.avatarUrl]));
  const ids = notices.filter((item) => !item.read).map((item) => item.id);
  const friendRead = useFriendSettings();
  const releasesUnread = pages[0]?.unreadCount ?? 0;
  const rooms = useRooms();
  const requests = rooms.data?.requests ?? [];
  const invitations = rooms.data?.invitations ?? [];
  const roomRows = useRoomRows(rooms.data, open);
  const { resolution } = useMediaSummaryResolution(
    invitations.map((item) => item.mediaRef),
    { enabled: open },
  );
  const replyCount = replies.inbox.data?.count ?? 0;
  const unread = replyCount + releasesUnread + ids.length + invitations.length + requests.length;
  const busy =
    replies.read.isPending ||
    friendRead.isPending ||
    read.isPending ||
    clear.isPending ||
    undo.isPending;
  const runAction = (action: () => void) => {
    setError('');
    heading.current?.focus();
    action();
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      data-closing={!open || undefined}
      onClose={() => {
        const path = destination.current;
        destination.current = null;
        if (path) void navigate(path, { replace: path === createPath(location) });
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPressed.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressed.current && event.target === event.currentTarget) onClose();
        backdropPressed.current = false;
      }}
      className="release-notifications-panel fixed inset-auto right-0 bottom-0 m-0 h-[min(85dvh,48rem)] max-h-none w-full max-w-none overflow-hidden rounded-t-overlay border border-border bg-background text-text-primary shadow-overlay lg:top-0 lg:h-dvh lg:w-112 lg:rounded-none lg:rounded-l-overlay"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 min-h-[calc(var(--spacing)*216)] opacity-watermark"
      >
        {watermarkPositions.map((position) => (
          <YaneMark
            key={position}
            className={`absolute -translate-1/2 text-watermark ${position}`}
          />
        ))}
      </div>
      <div className="relative flex h-full flex-col" inert={!open}>
        <header className="flex shrink-0 items-center gap-2 border-b border-border bg-popover/75 px-3 py-3 min-[360px]:px-4 sm:gap-3 sm:px-5">
          <span className="hidden size-9 shrink-0 place-items-center rounded-control bg-watermark/15 text-accent-text min-[360px]:grid sm:size-10">
            <BellIcon className="size-5" aria-hidden="true" />
          </span>
          <h2
            ref={heading}
            id={titleId}
            tabIndex={-1}
            className="min-w-0 flex-1 truncate text-base font-semibold outline-none sm:text-lg"
          >
            Уведомления
          </h2>
          <div
            className="flex shrink-0 items-center rounded-control border border-border bg-popover"
            role="group"
            aria-label="Действия с уведомлениями"
          >
            <Button
              iconOnly
              variant="ghost"
              aria-label="Отметить все прочитанными"
              data-hint="Отметить все прочитанными"
              disabled={(!replyCount && !releasesUnread && !ids.length) || busy}
              onClick={() =>
                runAction(() => {
                  if (replyCount) replies.read.mutate(undefined);
                  if (releasesUnread) read.mutate(undefined);
                  if (ids.length) friendRead.mutate({ ids });
                })
              }
            >
              <CheckIcon aria-hidden="true" className="size-5" />
            </Button>
            <Button
              iconOnly
              variant="ghost"
              aria-label="Очистить уведомления о релизах"
              data-hint="Очистить уведомления о релизах"
              disabled={!groups.length || busy || Boolean(undoToken)}
              onClick={() => runAction(() => clear.mutate())}
            >
              <DeleteIcon aria-hidden="true" className="size-5" />
            </Button>
          </div>
          {unread > 0 && (
            <span
              className="grid h-9 min-w-9 shrink-0 place-items-center rounded-pill bg-watermark/15 px-2 text-xl leading-none font-bold text-accent-text tabular-nums"
              aria-label={`Непрочитанных: ${unread}`}
            >
              {unread}
            </span>
          )}
        </header>

        <Button
          variant="secondary"
          className="sr-only focus:not-sr-only focus:absolute focus:bottom-4 focus:left-4 focus:z-10"
          onClick={onClose}
        >
          Закрыть уведомления
        </Button>

        <div className="yane-content-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
          {rooms.isError && (
            <Feedback compact tone="error">
              Не удалось обновить приглашения.
            </Feedback>
          )}
          {roomRows.map(({ item, leaving }) => (
            <div
              className="room-notice-row"
              key={noticeKey(item)}
              inert={leaving}
              data-leaving={leaving || undefined}
            >
              <div className="min-h-0 min-w-0 overflow-clip">
                {'invitationId' in item ? (
                  <RoomNotice
                    open={open}
                    item={item}
                    media={
                      resolution?.matches.find((match) => match.requestedMediaRef === item.mediaRef)
                        ?.media
                    }
                    onClose={onClose}
                  />
                ) : (
                  <WatchNotice item={item} open={open} onClose={onClose} />
                )}
              </div>
            </div>
          ))}
          {(friends.isError || friendRead.isError) && (
            <Feedback tone="error" compact>
              Не удалось обновить уведомления о дружбе.
            </Feedback>
          )}
          {notices.length > 0 && (
            <section>
              <h3 className="mb-2 text-caption font-semibold text-text-secondary">
                Заявки в друзья
              </h3>
              <ul className="space-y-2">
                {notices.map((item) => (
                  <FriendNotification avatar={avatars.get(item.userId)} key={item.id} item={item} />
                ))}
              </ul>
            </section>
          )}
          {(replies.inbox.isError || replies.read.isError) && (
            <Feedback tone="error">Не удалось обновить уведомления об ответах.</Feedback>
          )}
          {replyCount > 0 && (
            <section>
              <h3 className="mb-2 text-caption font-semibold text-text-secondary">
                Ответы на комментарии · {replyCount}
              </h3>
              <ul className="space-y-2">
                {replies.inbox.data?.items.map((item) => {
                  const path =
                    '/media/' +
                    encodeURIComponent(item.slug) +
                    '#comment-' +
                    shortId(item.commentId, 'media_comment_');
                  return (
                    <li key={item.commentId}>
                      <Link
                        className="notice-card block space-y-2 hover:border-watermark/50 focus-visible:outline-2 focus-visible:outline-action"
                        to={path}
                        onClick={(event) => {
                          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
                            return;
                          event.preventDefault();
                          destination.current = path;
                          replies.read.mutate(item.commentId);
                          onClose();
                        }}
                      >
                        <NoticeSender
                          sender={{ ...item, avatarUrl: mapAvatarUrl(item.avatarUrl) }}
                          time={<NoticeTime date={item.createdAt} read={false} />}
                        />
                        <p className="line-clamp-3 text-text-primary">{item.preview}</p>
                        <span className="block text-caption font-semibold text-accent-text">
                          Перейти к ответу →
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {inbox.isPending && (
            <div aria-busy="true" aria-label="Загружаем уведомления" className="space-y-2">
              {[1, 2, 3].map((key) => (
                <Skeleton key={key} className="h-20" />
              ))}
            </div>
          )}
          {inbox.isError && (
            <Feedback
              tone="error"
              actions={
                <Button size="small" variant="secondary" onClick={() => void refetch()}>
                  Повторить
                </Button>
              }
            >
              Не удалось загрузить уведомления.
            </Feedback>
          )}
          {replies.inbox.isSuccess &&
            !replyCount &&
            !friends.isPending &&
            !friends.isError &&
            !notices.length &&
            !requests.length &&
            !invitations.length &&
            (SERVER_TORRENT_ENABLED || rooms.isSuccess) &&
            !inbox.isPending &&
            !inbox.isError &&
            !groups.length && (
              <p className="rounded-control border border-border p-4 text-sm text-text-secondary">
                Пока нет уведомлений.
              </p>
            )}
          {groups.map(([day, group]) => (
            <section key={day}>
              <h3 className="mb-2 text-caption font-semibold text-text-secondary">{group.label}</h3>
              <ul className="space-y-2">
                {group.items.map((item) => (
                  <NotificationRow
                    key={item.id}
                    item={item}
                    onClick={(event) => {
                      // Navigate after the dialog releases focus so the destination can receive it.
                      if (
                        event.button === 0 &&
                        !event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.shiftKey
                      ) {
                        event.preventDefault();
                        destination.current = event.currentTarget.pathname;
                      }
                      if (!item.readAt) read.mutate(item.id);
                      onClose();
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
          {inbox.hasNextPage && (
            <Button
              className="w-full"
              variant="secondary"
              disabled={inbox.isFetching}
              onClick={() => void inbox.fetchNextPage()}
            >
              {inbox.isFetchingNextPage ? 'Загрузка…' : 'Показать ещё'}
            </Button>
          )}
        </div>

        {(error || undoToken) && (
          <footer className="shrink-0 space-y-2 border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
            {error && (
              <Feedback tone="error" compact>
                {error}
              </Feedback>
            )}
            {undoToken && (
              <div className="flex items-center justify-between gap-2" role="status">
                <span className="text-sm text-text-secondary">Уведомления о релизах очищены</span>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={undo.isPending}
                  onClick={() => {
                    setError('');
                    undo.mutate(undoToken);
                  }}
                >
                  Отменить
                </Button>
              </div>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}
