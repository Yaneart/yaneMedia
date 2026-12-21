import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ApiClientError } from '@/shared/api';
import { IconButton, YaneMark } from '@/shared';
import { CloseIcon, MoreIcon } from '@/shared/ui/Icons';
import { postRoom } from './useRooms';
import { usePlayerChat, usePlayerMenu } from './usePlayerChat';
import './reactions.css';

const reactions = [
  ['❤️', 'love', 'Люблю'],
  ['😂', 'laugh', 'Смешно'],
  ['🔥', 'fire', 'Огонь'],
  ['yane-star', null, 'Шедевр yaneMedia'],
  ['😮', 'wow', 'Удивление'],
  ['🍿', 'popcorn', 'Попкорн'],
  ['👏', 'clap', 'Браво'],
  ['yane-love', 'love', 'Любимка yaneMedia'],
  ['👍', 'like', 'Класс'],
  ['😢', 'cry', 'До слёз'],
  ['😱', 'scared', 'Страшно'],
  ['🤯', 'mind', 'Взрыв мозга'],
  ['😍', 'hearts', 'В восторге'],
  ['😡', 'angry', 'Злюсь'],
  ['😴', 'sleep', 'Скучно'],
  ['😎', 'cool', 'Круто'],
  ['👀', 'eyes', 'Интересно'],
  ['🤡', 'clown', 'Клоун'],
] as const;
type Reaction = (typeof reactions)[number];

function Sticker({ reaction: [id, image] }: { reaction: Reaction }) {
  if (id === 'yane-star')
    return (
      <span className="yane-medal">
        <YaneMark />
      </span>
    );
  return (
    <span className="room-sticker">
      <img draggable={false} src={'/reactions/' + image + '.png'} alt="" />
      {id === 'yane-love' && <YaneMark />}
    </span>
  );
}

function Bursts({ roomId }: { roomId: string }) {
  const [items, setItems] = useState<{ id: number; reaction: Reaction }[]>([]);
  useEffect(() => {
    let sequence = 0;
    function show(event: Event) {
      const reaction = reactions.find(([key]) => key === (event as CustomEvent<string>).detail);
      if (!reaction) return;
      const item = { id: sequence++, reaction };
      setItems((old) => [...old.slice(-9), item]);
    }
    const name = 'room-reaction:' + roomId;
    window.addEventListener(name, show);
    return () => window.removeEventListener(name, show);
  }, [roomId]);
  return (
    <div slot="overlay" className="room-bursts" aria-hidden>
      {items.map(({ id, reaction }) => (
        <span
          key={id}
          style={{ left: ((id * 37) % 10) * 8 + '%', bottom: (id % 3) * 12 + '%' }}
          onAnimationEnd={() => setItems((old) => old.filter((i) => i.id !== id))}
        >
          <Sticker reaction={reaction} />
        </span>
      ))}
    </div>
  );
}

type Props = {
  roomId: string;
  frame: RefObject<HTMLDivElement | null>;
  player: HTMLElement | null;
};
export function RoomReactions({ roomId, frame, player }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const menu = usePlayerMenu(setExpanded);
  const target = usePlayerChat(player)?.control;
  const surface = player ?? frame.current;
  useEffect(() => setExpanded(false), [target]);
  useEffect(() => {
    if (!expanded || target) return;
    function outside(e: Event) {
      if (panel.current && !e.composedPath().includes(panel.current)) setExpanded(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setExpanded(false);
        panel.current?.querySelector<HTMLButtonElement>('.reaction-more')?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [expanded, target]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  async function send(emoji: string) {
    try {
      await postRoom('/' + roomId + '/reactions', { emoji });
      setNotice('');
    } catch (error) {
      setNotice(
        error instanceof ApiClientError && error.status === 429
          ? 'Секунду, слишком быстро'
          : 'Не удалось отправить реакцию',
      );
    }
  }
  const bar = (
    <div
      {...(target ? { ...menu, 'data-yp-surface': '' } : { ref: panel })}
      role="group"
      aria-label="Быстрые реакции"
      className="reaction-bar"
      data-floating={!!target}
      data-expanded={expanded}
    >
      {target && (
        <div className="flex w-full items-center gap-1 pl-3 text-sm font-semibold">
          <span className="mr-auto">Реакции</span>
          <IconButton
            variant="bare"
            size="small"
            aria-label="Закрыть реакции"
            onClick={() => setExpanded(false)}
          >
            <CloseIcon className="size-5" />
          </IconButton>
        </div>
      )}
      <div className="reaction-list">
        {reactions.map((reaction) => (
          <IconButton
            key={reaction[0]}
            size="custom"
            variant="bare"
            data-hint={reaction[2]}
            aria-label={reaction[2]}
            onClick={() => void send(reaction[0])}
          >
            <Sticker reaction={reaction} />
          </IconButton>
        ))}
      </div>
      {!target && (
        <IconButton
          variant="ghost"
          size="custom"
          className="reaction-more"
          data-hint={expanded ? 'Свернуть реакции' : 'Все реакции'}
          aria-expanded={expanded}
          aria-label={expanded ? 'Свернуть реакции' : 'Все реакции'}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <CloseIcon className="size-5" /> : <MoreIcon className="size-5" />}
        </IconButton>
      )}
    </div>
  );
  return (
    <>
      {surface &&
        createPortal(
          <>
            <Bursts roomId={roomId} />
            {notice && (
              <span
                slot="overlay"
                role="status"
                className="pointer-events-none absolute left-1/2 top-[22%] z-10 -translate-x-1/2 rounded-full bg-black/75 px-3 py-2 text-center text-xs text-white"
              >
                {notice}
              </span>
            )}
          </>,
          surface,
        )}
      {target ? (
        createPortal(
          <>
            <button
              type="button"
              slot="controls"
              data-yp-control=""
              data-tooltip="Реакции"
              aria-controls={menu.id}
              aria-label="Реакции"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M8 14q4 5 8 0M9 10h.1m5.8 0h.1" />
              </svg>
            </button>
            {expanded && bar}
          </>,
          target,
        )
      ) : (
        <div className="reaction-tray">{bar}</div>
      )}
    </>
  );
}
