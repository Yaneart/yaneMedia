import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { accountQueryKey } from '@/entities/auth';
import { apiRequest } from '@/shared/api';
import { actionLink, Button, Feedback, Select } from '@/shared';

const modes = [
  { value: 'off', label: 'Выключены' },
  { value: 'instant', label: 'Сразу при появлении напоминания' },
  { value: 'daily', label: 'Релизы в сводке после 20:00 МСК' },
] as const;
type Mode = (typeof modes)[number]['value'];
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
          <Button variant="subtle" onClick={() => void settings.refetch()}>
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
      className="@container mt-2 grid min-w-0 scroll-mt-24 gap-3 rounded-control border border-border bg-surface-elevated/55 p-3"
    >
      <div className="flex flex-col gap-3 @md:flex-row @md:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current">
              <path d="M21.8 4.4 18.6 20c-.2 1-1 1.2-1.8.6l-7-5.2c-.6-.5-.5-.9 0-1.4l7.5-7c.4-.4.1-.6-.4-.3L7.2 13l-4.9-1.5c-1-.3-1-1 .2-1.5l17.8-6.9c1-.4 1.7.1 1.5 1.3Z" />
            </svg>
          </span>
          <div>
            <h3 className="text-sm font-semibold text-text-primary">Бот в Telegram</h3>
            <p className="text-sm text-balance text-text-secondary">
              {settings.data.connected
                ? 'Чат подключён'
                : linkUrl
                  ? 'Нажмите «Запустить». Ссылка действует 10 минут.'
                  : 'Поиск тайтлов и уведомления в личном чате.'}
            </p>
          </div>
        </div>
        {settings.data.connected && (
          <div className="flex flex-wrap items-center gap-2">
            <a
              className={actionLink.subtle}
              href={settings.data.botUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Открыть бота
            </a>
            <Button
              variant="danger"
              disabled={change.isPending}
              onClick={() => change.mutate('disconnect')}
            >
              Отключить чат
            </Button>
          </div>
        )}
        {!settings.data.connected &&
          (linkUrl ? (
            <div className="flex items-center gap-1">
              <a
                className={`${actionLink.subtle} flex-1 whitespace-nowrap`}
                href={linkUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Открыть Telegram
              </a>
              <Button
                variant="ghost"
                iconOnly
                aria-label="Создать новую ссылку"
                data-hint="Создать новую ссылку"
                disabled={change.isPending}
                onClick={() => change.mutate('link')}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6" />
                </svg>
              </Button>
            </div>
          ) : (
            <Button
              variant="subtle"
              disabled={change.isPending}
              onClick={() => change.mutate('link')}
            >
              Подключить Telegram
            </Button>
          ))}
      </div>
      {settings.data.connected && (
        <>
          <fieldset className="min-w-0 text-sm text-text-primary" disabled={change.isPending}>
            <div className="flex flex-col gap-1 @md:flex-row @md:items-center @md:gap-3">
              <span>Уведомления в Telegram</span>
              <Select
                aria-label="Уведомления в Telegram"
                className="w-full @md:w-auto @md:flex-1"
                value={settings.data.mode}
                options={modes}
                placeholder="Выберите режим"
                allowEmpty={false}
                matchMenuWidth
                onChange={(value) => {
                  const mode = modes.find((option) => option.value === value);
                  if (mode) change.mutate(mode.value);
                }}
              />
            </div>
          </fieldset>
          {!releaseEnabled && settings.data.mode !== 'off' && (
            <p className="text-sm text-text-secondary">
              Релизы из избранного отключены. Личные уведомления будут приходить сразу.
            </p>
          )}
        </>
      )}
      {change.isError && (
        <Feedback tone="error">Не удалось сохранить настройку. Попробуйте ещё раз.</Feedback>
      )}
    </div>
  );
}
