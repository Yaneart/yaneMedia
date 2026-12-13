import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { accountQueryKey } from '@/entities/auth';
import { apiRequest } from '@/shared/api';
import { Button, Feedback } from '@/shared';

type Mode = 'off' | 'instant' | 'daily';
type Settings = { available: boolean; connected: boolean; mode: Mode; botUrl?: string };
const path = '/telegram-bot/settings';
const csrf = { 'X-YaneMedia-CSRF': '1' };

export function TelegramBotSettings({
  accountKey,
  releaseEnabled,
}: {
  accountKey: string;
  releaseEnabled: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = [...accountQueryKey, accountKey, 'telegram-bot'];
  const [link, setLink] = useState<{ accountKey: string; url: string; expiresAt: number }>();
  const section = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  const linkUrl = link?.accountKey === accountKey ? link.url : undefined;
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiRequest<Settings>(path, { signal, credentials: 'include' }),
    refetchInterval: (query) =>
      linkUrl && link && Date.now() < link.expiresAt && !query.state.data?.connected
        ? 5_000
        : false,
    retry: false,
  });
  const change = useMutation({
    mutationFn: async (action: Mode | 'link' | 'disconnect') => {
      if (action === 'link') {
        return apiRequest<{ url: string }>(path + '/link', {
          method: 'POST',
          credentials: 'include',
          headers: csrf,
        });
      }
      if (action === 'disconnect') {
        await apiRequest<void>(path, { method: 'DELETE', credentials: 'include', headers: csrf });
      } else {
        await apiRequest<Settings>(path, {
          method: 'PATCH',
          credentials: 'include',
          headers: { ...csrf, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: action }),
        });
      }
    },
    onSuccess: async (response) => {
      setLink(
        response ? { accountKey, url: response.url, expiresAt: Date.now() + 600_000 } : undefined,
      );
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const available = settings.data?.available;
  useEffect(() => {
    if (available && hash === '#telegram-bot') section.current?.scrollIntoView();
  }, [available, hash]);
  if (settings.isError) {
    return (
      <Feedback
        className="mt-2"
        tone="error"
        actions={
          <Button variant="secondary" size="small" onClick={() => void settings.refetch()}>
            Повторить
          </Button>
        }
      >
        Не удалось загрузить настройки Telegram.
      </Feedback>
    );
  }
  if (!settings.data?.available) return null;

  return (
    <div
      id="telegram-bot"
      ref={section}
      className="mt-2 grid min-w-0 scroll-mt-24 gap-2 rounded-control border border-border p-3"
    >
      <h3 className="text-sm font-semibold text-text-primary">Бот в Telegram</h3>
      {settings.data.connected ? (
        <>
          <label className="grid gap-1 text-sm text-text-primary">
            Уведомления в Telegram
            <select
              className="min-w-0 rounded-control border border-border bg-control p-2"
              value={settings.data.mode}
              disabled={change.isPending}
              onChange={(event) => change.mutate(event.currentTarget.value as Mode)}
            >
              <option value="off">Выключены</option>
              <option value="instant">Сразу при появлении напоминания</option>
              <option value="daily">Сводка после 20:00 МСК</option>
            </select>
          </label>
          {!releaseEnabled && settings.data.mode !== 'off' && (
            <p className="text-sm text-text-secondary">
              Включите уведомления о релизах из избранного выше.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <a
              className="text-sm font-semibold text-text-primary underline"
              href={settings.data.botUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Открыть бота
            </a>
            <Button
              variant="secondary"
              size="small"
              disabled={change.isPending}
              onClick={() => change.mutate('disconnect')}
            >
              Отключить чат
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-text-secondary">
            Подключите личный чат, чтобы искать тайтлы, продолжать просмотр и получать релизы из
            избранного.
          </p>
          {linkUrl && (
            <>
              <a
                className="text-sm font-semibold text-text-primary underline"
                href={linkUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Открыть Telegram и нажать «Запустить»
              </a>
              <p className="text-sm text-text-secondary">
                Ссылка действует 10 минут. Откройте её в своём Telegram.
              </p>
            </>
          )}
          <Button
            className="justify-self-start"
            variant="secondary"
            size="small"
            disabled={change.isPending}
            onClick={() => change.mutate('link')}
          >
            {linkUrl ? 'Создать новую ссылку' : 'Подключить Telegram'}
          </Button>
        </>
      )}
      {change.isError && (
        <Feedback tone="error">Не удалось сохранить настройку. Попробуйте ещё раз.</Feedback>
      )}
    </div>
  );
}
