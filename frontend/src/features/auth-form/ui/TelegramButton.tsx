import { getTelegramStatus, startTelegram } from '@/entities/auth';
import { Button, Feedback } from '@/shared';
import { ApiClientError } from '@/shared/api';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import type { SocialActionIntent } from '@/features/social-access';

const tryAgain = 'Не удалось продолжить через Telegram. Попробуйте ещё раз.';
const messages: Record<string, string> = {
  conflict: 'Этот Telegram уже привязан к другому аккаунту yaneMedia.',
  blocked: 'Аккаунт yaneMedia заблокирован.',
  error: tryAgain,
};

export function TelegramButton({
  mode = 'login',
  returnTo,
  linked,
  intent,
  disabled,
}: {
  mode?: 'login' | 'link';
  returnTo?: string;
  linked?: true;
  intent?: SocialActionIntent | null;
  disabled?: boolean;
}) {
  const [params] = useSearchParams();
  const result = params.get('telegram') ?? '';
  const status = useQuery({
    queryKey: ['auth', 'telegram'],
    queryFn: ({ signal }) => getTelegramStatus(signal),
    staleTime: 60_000,
    retry: false,
    enabled: !linked,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const feedback = error ?? (Object.hasOwn(messages, result) ? messages[result] : undefined);

  if (!linked && !status.data?.enabled && !feedback) return null;

  return (
    <div className="grid gap-2">
      {linked ? (
        <p className="text-sm font-semibold text-text-secondary">Telegram привязан</p>
      ) : (
        status.data?.enabled && (
          <Button
            type="button"
            variant={mode === 'link' ? 'subtle' : 'secondary'}
            disabled={pending || disabled}
            onClick={async () => {
              if (pending) return;
              setPending(true);
              setError(undefined);
              try {
                const { url } = await startTelegram(mode, returnTo, intent ?? undefined);
                window.location.assign(url);
              } catch (error) {
                setPending(false);
                setError(
                  error instanceof ApiClientError && error.status === 429
                    ? 'Слишком много попыток. Повторите через минуту.'
                    : tryAgain,
                );
              }
            }}
          >
            {pending
              ? 'Открываем Telegram…'
              : mode === 'link'
                ? 'Привязать Telegram'
                : 'Войти через Telegram'}
          </Button>
        )
      )}
      {linked && result === 'linked' && (
        <Feedback tone="success">Telegram можно использовать для входа.</Feedback>
      )}
      {feedback && <Feedback tone="error">{feedback}</Feedback>}
    </div>
  );
}
