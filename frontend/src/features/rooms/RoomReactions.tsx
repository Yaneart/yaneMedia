import { useEffect, useState, type RefObject } from 'react';
import { useMutation } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { ApiClientError } from '@/shared/api';
import { postRoom } from './useRooms';

const reactions = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

type Props = { roomId: string; frame: RefObject<HTMLDivElement | null> };

export function RoomReactions({ roomId, frame }: Props) {
  const { state } = useAuth();
  const account = state.status === 'authenticated' ? getAuthAccountKey(state.user) : '';
  const key = 'hideRoomReactions:' + account;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const send = useMutation({
    mutationFn: (emoji: string) => postRoom('/' + roomId + '/reactions', { emoji }),
  });

  useEffect(() => {
    const video = frame.current;
    if (!video || hidden) return;
    const eventName = 'room-reaction:' + roomId;
    const layer = document.createElement('div');
    // Fullscreen can move the layer into the player's shadow tree, outside app styles.
    layer.style.cssText =
      'pointer-events:none;position:absolute;left:4%;top:37%;z-index:1000;display:flex;gap:4px;font-size:clamp(24px,4vw,30px);line-height:1.2';
    layer.setAttribute('aria-hidden', 'true');
    function attach() {
      const full = document.fullscreenElement;
      if (full && video?.contains(full)) {
        // A fullscreen player host has no slot for light DOM children.
        const root = full.shadowRoot;
        (root?.fullscreenElement ?? root ?? full).append(layer);
      } else {
        video?.append(layer);
      }
    }
    function show(event: Event) {
      const emoji = (event as CustomEvent<string>).detail;
      if (!reactions.includes(emoji)) return;
      const item = document.createElement('span');
      item.textContent = emoji;
      if (layer.childElementCount >= 3) layer.firstElementChild?.remove();
      layer.append(item);
      const rise = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : -16;
      const animation = item.animate(
        [
          { opacity: 1 },
          { opacity: 1, offset: 0.7 },
          { opacity: 0, transform: 'translateY(' + rise + 'px)' },
        ],
        1800,
      );
      animation.onfinish = () => item.remove();
    }
    attach();
    document.addEventListener('fullscreenchange', attach);
    window.addEventListener(eventName, show);
    return () => {
      window.removeEventListener(eventName, show);
      document.removeEventListener('fullscreenchange', attach);
      layer.remove();
    };
  }, [roomId, frame, hidden]);

  return (
    <section
      role="group"
      aria-label="Быстрые реакции"
      className="flex flex-wrap items-center gap-1 py-1"
    >
      {reactions.map((emoji) => (
        <button
          key={emoji}
          type="button"
          className="size-9 rounded-full text-xl hover:bg-surface"
          onClick={() => send.mutate(emoji)}
        >
          {emoji}
        </button>
      ))}
      <button
        type="button"
        className="ml-auto min-h-9 px-2 text-sm"
        onClick={() => {
          setHidden(!hidden);
          try {
            localStorage.setItem(key, hidden ? '0' : '1');
          } catch {
            // Keep the in-memory preference when browser storage is disabled.
          }
        }}
      >
        {hidden ? 'Показать' : 'Скрыть'}
        <span className="sr-only"> реакции у меня</span>
      </button>
      {send.isError && (
        <span role="status" className="w-full text-caption">
          {send.error instanceof ApiClientError && send.error.status === 429
            ? 'Не больше трёх реакций за 5 секунд'
            : 'Не удалось отправить реакцию'}
        </span>
      )}
    </section>
  );
}
