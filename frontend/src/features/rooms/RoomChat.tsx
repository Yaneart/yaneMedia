import NotificationIcon from '@mingcute/react/core-regular/notification';
import NotificationOffIcon from '@mingcute/react/core-regular/notification-off';
import { usePlayerChat, usePlayerMenu } from './usePlayerChat';
import { createPortal } from 'react-dom';
import ChatIcon from '@mingcute/react/core-regular/chat-3';
import SendIcon from '@mingcute/react/core-regular/send-plane';
import { ArrowRightIcon, CloseIcon } from '@/shared/ui/Icons';
import { mapAvatarUrl } from '@/entities/profile/api/profileApi';
import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { ApiClientError, apiRequest } from '@/shared/api';
import { Button, IconButton, YaneMark } from '@/shared';
import { postRoom, type Room } from './useRooms';

type Message = { id: string; userId: string; text: string; sentAt: number; mine: boolean };

export function RoomChat({
  room,
  slot,
  chatPlayer,
}: {
  room: Room;
  slot: HTMLElement;
  chatPlayer: HTMLElement | null;
}) {
  const { state } = useAuth();
  const account = state.status === 'authenticated' ? getAuthAccountKey(state.user) : '';
  const client = useQueryClient();
  const queryKey = ['account', account, 'chat', room.id];
  const path = '/' + room.id + '/chat';
  const chat = useQuery({
    queryKey,
    enabled: !!account,
    gcTime: 0,
    queryFn: ({ signal }) =>
      apiRequest<Message[]>('/rooms' + path, { credentials: 'include', signal }),
  });
  const player = usePlayerChat(chatPlayer);
  const overlay = player?.overlay;
  const preference = 'hideChatPreviews:' + account;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(preference) === '1';
    } catch {
      return false;
    }
  });
  function togglePreviews() {
    setHidden(!hidden);
    try {
      localStorage.setItem(preference, hidden ? '0' : '1');
    } catch {
      /* Session only. */
    }
  }
  const [sidebar, setSidebar] = useState(false);
  const [composing, setComposing] = useState(false);
  const menu = usePlayerMenu(setComposing);
  const open = overlay ? composing : sidebar;
  useLayoutEffect(() => {
    if (!overlay) setComposing(false);
  }, [overlay]);
  const previousFrame = useRef<DOMRect | null>(null);
  const [draft, setDraft] = useState('');
  const [seen, setSeen] = useState<string>();
  const log = useRef<HTMLDivElement>(null);
  const messages = chat.data ?? [];
  const last = messages.at(-1)?.id;
  const input = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<[number, number]>([0, 0]);
  const toggle = useRef<HTMLButtonElement>(null);
  const [following, setFollowing] = useState(true);
  const unread = (!overlay || hidden) && last && last !== seen && !messages.at(-1)?.mine;

  function changeOpen(next: boolean) {
    if (!player && window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      previousFrame.current = slot.closest('.media-player-frame')?.getBoundingClientRect() ?? null;
    }
    if (overlay) setComposing(next);
    else setSidebar(next);
  }

  useLayoutEffect(() => {
    const from = previousFrame.current;
    previousFrame.current = null;
    const frame = slot.closest('.media-player-frame');
    const panel = log.current?.closest('.room-chat');
    if (open && !player && frame && panel) {
      const stacked = panel.getBoundingClientRect().top >= frame.getBoundingClientRect().bottom;
      if (stacked) panel.scrollIntoView({ block: 'end' });
      else frame.scrollIntoView({ block: 'nearest' });
    }
    if (open) {
      input.current?.setSelectionRange(...selection.current);
      if (overlay || window.matchMedia('(pointer: fine)').matches)
        input.current?.focus({ preventScroll: true });
    }
    if (!from || !frame || player) return;
    const to = frame.getBoundingClientRect();
    if (!to.width || !from.width || (from.left === to.left && from.width === to.width)) return;
    const animation = frame.animate(
      [
        {
          transformOrigin: 'top left',
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`,
        },
        { transformOrigin: 'top left', transform: 'none' },
      ],
      { duration: 240, easing: 'ease-out' },
    );
    return () => animation.cancel();
  }, [open, player, slot, overlay]);

  useLayoutEffect(() => {
    const node = log.current;
    if (!open || !following || !node) return;
    const scrollToLatest = () => {
      node.scrollTop = node.scrollHeight;
    };
    scrollToLatest();
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, following, last, overlay]);

  function close() {
    if (!overlay && following) setSeen(last);
    changeOpen(false);
    toggle.current?.focus({ preventScroll: true });
    if (!player) requestAnimationFrame(() => toggle.current?.scrollIntoView({ block: 'nearest' }));
  }

  const send = useMutation({
    mutationFn: (text: string) => postRoom(path, { text }),
    onSuccess: (_, text) => {
      setDraft((current) => (current.trim() === text ? '' : current));
      if (!overlay) setFollowing(true);
      void client.invalidateQueries({ queryKey });
    },
  });

  const Toggle = player ? 'button' : Button;
  const panel = open && (
    <section
      aria-label="Чат комнаты"
      {...(overlay ? menu : {})}
      data-overlay={!!overlay}
      className={
        overlay
          ? 'room-compose'
          : 'room-chat flex min-w-0 flex-col overflow-hidden rounded-card border border-context-border bg-surface text-sm shadow-surface'
      }
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {!overlay && (
        <>
          <header className="relative flex shrink-0 items-center gap-2 overflow-hidden border-b border-context-border bg-watermark/10 px-3 py-2">
            <YaneMark className="pointer-events-none absolute -top-8 right-8 size-32 rotate-12 text-watermark opacity-15" />
            <ChatIcon className="size-5 text-accent-text" />
            <h2 className="mr-auto font-semibold">Чат комнаты</h2>
            <IconButton
              aria-label="Закрыть чат"
              size="small"
              variant="ghost"
              className="hover:bg-watermark/20! hover:text-accent-text!"
              onClick={close}
            >
              <CloseIcon className="size-5" />
            </IconButton>
          </header>
          <div className="relative min-h-0 flex-1">
            <div
              role="log"
              aria-label="Сообщения"
              ref={log}
              onScroll={({ currentTarget: n }) => {
                const bottom = n.scrollHeight - n.scrollTop - n.clientHeight < 24;
                if (!bottom && following) setSeen(last);
                setFollowing(bottom);
              }}
              className="flex h-full flex-col gap-3 overflow-y-auto overscroll-contain p-3 [scrollbar-width:thin]"
            >
              {!messages.length && (
                <div className="m-auto flex flex-col items-center gap-2 text-center text-text-secondary">
                  <span className="grid size-12 place-items-center rounded-full bg-watermark/15 text-accent-text">
                    <ChatIcon className="size-6" />
                  </span>
                  {chat.isError ? (
                    <Button variant="subtle" size="small" onClick={() => void chat.refetch()}>
                      Повторить загрузку
                    </Button>
                  ) : chat.isPending ? (
                    'Загрузка…'
                  ) : (
                    <>
                      <strong className="text-text-primary">Пока нет сообщений</strong>Обсудите
                      просмотр с друзьями
                    </>
                  )}
                </div>
              )}
              {messages.map((m) => {
                const author = room.members.find((p) => p.userId === m.userId);
                const avatar = author && mapAvatarUrl(author.avatarUrl);
                return (
                  <div
                    key={m.id}
                    className={
                      'flex max-w-[92%] shrink-0 items-end gap-2 first:mt-auto ' +
                      (m.mine ? 'self-end' : 'self-start')
                    }
                  >
                    {!m.mine && (
                      <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 font-semibold text-accent-text">
                        {avatar ? (
                          <img src={avatar} alt="" className="size-full object-cover" />
                        ) : (
                          (author?.displayName.slice(0, 1) ?? '?')
                        )}
                      </span>
                    )}
                    <div
                      data-mine={m.mine}
                      className={
                        'min-w-0 rounded-2xl px-3 py-2 ' +
                        (m.mine
                          ? 'rounded-br-sm bg-watermark/25'
                          : 'rounded-bl-sm bg-surface-elevated')
                      }
                    >
                      <div className="mb-1 flex items-baseline gap-3 text-xs">
                        <strong className="truncate text-accent-text">
                          {m.mine ? 'Вы' : (author?.displayName ?? 'Бывший участник')}
                        </strong>
                        <time className="ml-auto text-text-secondary tabular-nums">
                          {new Date(m.sentAt).toLocaleTimeString('ru', {
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          })}
                        </time>
                      </div>
                      <p className="wrap-anywhere whitespace-pre-wrap">{m.text}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            {!following && (
              <Button
                size="small"
                variant="secondary"
                className="absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap shadow-surface"
                onClick={() => setFollowing(true)}
              >
                {unread ? 'Новые сообщения' : 'Вниз'}
                <ArrowRightIcon className="size-4 rotate-90" />
              </Button>
            )}
          </div>
        </>
      )}
      <form
        className="shrink-0 p-3 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim() && !send.isPending) send.mutate(draft.trim());
          input.current?.focus({ preventScroll: true });
        }}
      >
        <div className="flex items-end gap-1 rounded-2xl border border-context-border bg-surface-elevated p-1 transition-shadow focus-within:border-watermark focus-within:ring-2 focus-within:ring-watermark/25 hover:border-watermark/70">
          {overlay && (
            <>
              <IconButton
                size="small"
                variant="ghost"
                className="relative"
                onClick={togglePreviews}
                aria-pressed={!hidden}
                aria-label="Сообщения поверх видео"
                title={
                  hidden ? 'Показывать сообщения поверх видео' : 'Скрыть сообщения поверх видео'
                }
              >
                {hidden ? (
                  <NotificationOffIcon className="size-5" />
                ) : (
                  <NotificationIcon className="size-5" />
                )}
              </IconButton>
              <IconButton
                aria-label="Закрыть чат"
                size="small"
                variant="ghost"
                className="order-last"
                onClick={close}
              >
                <CloseIcon className="size-5" />
              </IconButton>
            </>
          )}
          <textarea
            ref={input}
            onBlur={({ currentTarget }) => {
              selection.current = [currentTarget.selectionStart, currentTarget.selectionEnd];
            }}
            rows={1}
            aria-label="Сообщение"
            placeholder="Сообщение…"
            maxLength={500}
            value={draft}
            onChange={({ currentTarget }) => {
              selection.current = [currentTarget.selectionStart, currentTarget.selectionEnd];
              setDraft(currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            className="max-h-24 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-base leading-6 outline-none! [field-sizing:content] sm:text-sm"
          />
          {draft.length >= 450 && (
            <span className="self-center text-xs text-text-secondary">{500 - draft.length}</span>
          )}
          <IconButton
            type="submit"
            aria-label="Отправить"
            variant="bare"
            size="custom"
            disabled={!draft.trim() || send.isPending}
            className="group size-10 shrink-0 rounded-xl! bg-watermark text-white hover:shadow-lg hover:shadow-watermark/40 disabled:bg-transparent disabled:text-text-secondary"
          >
            <SendIcon className="size-5 motion-safe:transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </IconButton>
        </div>
        {send.isError && (
          <p role="alert" className="mt-2 text-xs text-error">
            {send.error instanceof ApiClientError && send.error.status === 429
              ? 'До 5 сообщений за 10 секунд. Немного подождите.'
              : 'Не удалось отправить сообщение'}
          </p>
        )}
      </form>
    </section>
  );
  return (
    <>
      {createPortal(
        <Toggle
          type="button"
          ref={toggle}
          slot={player ? 'controls' : undefined}
          {...(player
            ? { 'data-yp-control': '', 'data-tooltip': 'Чат комнаты' }
            : ({ size: 'custom', variant: 'bare', title: 'Чат комнаты' } as const))}
          aria-controls={overlay ? menu.id : undefined}
          aria-expanded={open}
          aria-label={unread && !open ? 'Чат комнаты, новые сообщения' : 'Чат комнаты'}
          onKeyDown={(e) => e.stopPropagation()}
          className={
            player
              ? undefined
              : 'group relative scroll-mt-24 h-10 min-w-10 rounded-full! border border-context-border bg-surface-elevated text-sm hover:border-watermark hover:bg-watermark/20 hover:text-accent-text aria-expanded:border-watermark aria-expanded:bg-watermark/20 aria-expanded:text-accent-text sm:px-3'
          }
          onClick={() => {
            if (open) return close();
            changeOpen(true);
            if (!overlay) setFollowing(true);
          }}
        >
          {player ? (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M21 11.5a8.5 8.5 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.6-5A8 8 0 0 1 3 11.5a9 8.5 0 0 1 18 0Z" />
              <path d="M8 11.5h.1m3.9 0h.1m3.9 0h.1" strokeWidth="2.2" />
            </svg>
          ) : (
            <ChatIcon className="size-5 motion-safe:transition-transform group-hover:-rotate-6" />
          )}
          {!player && <span className="hidden sm:inline">Чат</span>}
          {!open && unread && (
            <span
              className={
                player
                  ? 'absolute top-1 right-1 size-2 rounded-full bg-accent-text'
                  : 'absolute right-0 top-0 size-2.5 rounded-full bg-accent-text ring-2 ring-surface'
              }
            />
          )}
        </Toggle>,
        player?.control ?? slot,
      )}
      {overlay
        ? createPortal(
            <>
              {panel}
              {!hidden && chat.data && <Previews messages={chat.data} room={room} />}
            </>,
            overlay,
          )
        : panel}
    </>
  );
}

function Previews({ messages, room }: { messages: Message[]; room: Room }) {
  const previous = useRef(messages);
  const [items, setItems] = useState<Message[]>([]);
  useLayoutEffect(() => {
    const known = new Set(previous.current.map((m) => m.id));
    previous.current = messages;
    const incoming = messages.filter((m) => !known.has(m.id));
    if (incoming.length) setItems((current) => [...current, ...incoming].slice(-3));
  }, [messages]);
  return (
    <div
      slot="overlay"
      className="room-previews pointer-events-none absolute right-[3%] top-[12%] z-1 flex max-h-[48%] w-[min(85%,22rem)] flex-col items-end gap-2 overflow-hidden text-sm text-white"
      aria-hidden
    >
      {items.map((m) => (
        <div
          key={m.id}
          onAnimationEnd={() => setItems((current) => current.filter((item) => item.id !== m.id))}
          className="max-w-full shrink-0 rounded-2xl rounded-tr-sm border border-white/10 bg-black/65 px-3 py-2 backdrop-blur-md"
        >
          <p className="line-clamp-2 wrap-anywhere">
            <strong className="mr-2 text-blue-300">
              {m.mine
                ? 'Вы'
                : (room.members.find((p) => p.userId === m.userId)?.displayName ?? 'Участник')}
            </strong>
            {m.text}
          </p>
        </div>
      ))}
    </div>
  );
}
