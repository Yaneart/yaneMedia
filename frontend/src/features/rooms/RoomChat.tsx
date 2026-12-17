import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { ApiClientError, apiRequest } from '@/shared/api';
import { Button } from '@/shared';
import { postRoom, type Room } from './useRooms';

type Message = { id: string; userId: string; text: string; sentAt: number };

export function RoomChat({ room }: { room: Room }) {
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
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [seen, setSeen] = useState<string>();
  const log = useRef<HTMLDivElement>(null);
  const messages = chat.data ?? [];
  const last = messages.at(-1)?.id;
  useEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [open, last]);
  const send = useMutation({
    mutationFn: (text: string) => postRoom(path, { text }),
    onSuccess: () => {
      setDraft('');
      void client.invalidateQueries({ queryKey });
    },
  });
  return (
    <section className="mt-2 rounded-card border border-context-border bg-surface text-sm">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-3 font-semibold"
        onClick={() => {
          setSeen(last);
          setOpen(!open);
        }}
      >
        Чат комнаты
        {!open && last && last !== seen && (
          <span className="text-caption text-accent-text">Новые сообщения</span>
        )}
        <span aria-hidden className="ml-auto">
          {open ? '−' : '+'}
        </span>
      </button>
      {open && (
        <div className="px-4 pb-3">
          <div
            role="log"
            aria-label="Сообщения"
            ref={log}
            className="max-h-44 space-y-2 overflow-y-auto overscroll-contain pb-3"
          >
            {chat.isError ? (
              <p>Не удалось загрузить чат</p>
            ) : (
              !messages.length && (
                <p className="text-text-secondary">
                  {chat.isPending ? 'Загрузка…' : 'Пока нет сообщений'}
                </p>
              )
            )}
            {messages.map((m) => (
              <p key={m.id} className="wrap-anywhere">
                <span className="mr-2 text-caption text-text-secondary">
                  {new Date(m.sentAt).toLocaleTimeString('ru', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <strong className="mr-2 text-accent-text">
                  {room.members.find((p) => p.userId === m.userId)?.displayName ??
                    'Бывший участник'}
                </strong>
                {m.text}
              </p>
            ))}
          </div>
          <form
            className="flex gap-2"
            onKeyDown={(e) => e.stopPropagation()}
            onKeyUp={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && !send.isPending) send.mutate(draft.trim());
            }}
          >
            <input
              className="min-w-0 flex-1 rounded-control bg-surface-elevated px-3 py-2"
              aria-label="Сообщение"
              placeholder="Сообщение…"
              maxLength={500}
              value={draft}
              readOnly={send.isPending}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button type="submit" size="small" disabled={!draft.trim() || send.isPending}>
              Отправить
            </Button>
          </form>
          {send.isError && (
            <p role="alert">
              {send.error instanceof ApiClientError && send.error.status === 429
                ? 'До 5 сообщений за 10 секунд. Немного подождите.'
                : 'Не удалось отправить сообщение'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
