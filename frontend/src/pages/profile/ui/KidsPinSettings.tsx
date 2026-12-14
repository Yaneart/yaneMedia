import LockIcon from '@mingcute/react/core-regular/lock';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { accountQueryKey } from '@/entities/auth';
import { KidsPinInput } from '@/features/kids-lock/KidsPinInput';
import {
  getKidsPinStatus,
  pinErrorMessage,
  removeKidsPin,
  setKidsPin,
} from '@/features/kids-lock/kidsPin';
import { Button, Feedback, Input } from '@/shared';

export function KidsPinSettings({
  accountKey,
  hasPassword = true,
}: {
  accountKey: string;
  hasPassword?: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = [...accountQueryKey, accountKey, 'kids-pin'];
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) => getKidsPinStatus(signal),
    retry: false,
    enabled: hasPassword,
  });
  const { hash } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const [action, setAction] = useState<'save' | 'remove' | null>(null);
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const removing = action === 'remove';

  useEffect(() => {
    if (hash !== '#kids-pin') return;
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash]);

  function closeEditor() {
    if (removing) heading.current?.focus({ preventScroll: true });
    setAction(null);
    setPin('');
    setPassword('');
    setError('');
  }

  return (
    <section
      id="kids-pin"
      aria-labelledby="kids-pin-heading"
      className="grid min-w-0 grid-rows-[auto_1fr] gap-3 rounded-card border border-border bg-surface/40 p-3 sm:p-4 wide:p-5"
    >
      <header className="flex items-center justify-between gap-3">
        <h2 ref={heading} id="kids-pin-heading" tabIndex={-1} className="text-heading">
          Детский режим
        </h2>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text">
          <LockIcon aria-hidden="true" className="size-5" />
        </span>
      </header>
      <div className="grid content-center gap-3">
        <p className="text-caption text-text-secondary">
          {hasPassword
            ? 'Задайте PIN из четырёх цифр, чтобы закрывать выход из Kids.'
            : 'Добавьте почту и пароль, чтобы настроить PIN-код.'}
        </p>
        {!hasPassword ? null : action ? (
          <form
            className="@container grid content-start gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (pending) return;
              setPending(true);
              setError('');
              try {
                const status = removing
                  ? await removeKidsPin(password)
                  : await setKidsPin(pin, password);
                await queryClient.cancelQueries({ queryKey, exact: true });
                queryClient.setQueryData(queryKey, status);
                closeEditor();
                setFeedback(removing ? 'PIN-код удалён' : 'PIN-код сохранён');
              } catch (error) {
                setError(
                  pinErrorMessage(
                    error,
                    removing ? 'Не удалось удалить PIN-код.' : 'Не удалось сохранить PIN-код.',
                  ),
                );
              } finally {
                setPending(false);
              }
            }}
          >
            <div className="grid gap-3 @lg:grid-cols-2 @lg:items-center">
              {removing ? (
                <p className="text-sm text-text-secondary">
                  Чтобы снова закрыть замок Kids, потребуется задать новый PIN-код.
                </p>
              ) : (
                <KidsPinInput newPin value={pin} onChange={setPin} disabled={pending} />
              )}
              <Input
                label="Пароль от аккаунта"
                type="password"
                autoComplete="current-password"
                autoFocus={removing}
                required
                minLength={8}
                maxLength={128}
                value={password}
                disabled={pending}
                onChange={(event) => setPassword(event.currentTarget.value)}
              />
            </div>
            {error && <Feedback tone="error">{error}</Feedback>}
            <div className="flex flex-wrap gap-2">
              <Button
                variant={removing ? 'danger' : 'primary'}
                type="submit"
                disabled={pending || (!removing && pin.length !== 4)}
              >
                {removing
                  ? pending
                    ? 'Удаляем…'
                    : 'Удалить PIN-код'
                  : pending
                    ? 'Сохраняем…'
                    : 'Сохранить PIN'}
              </Button>
              <Button variant="text" disabled={pending} onClick={closeEditor}>
                Отмена
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid justify-items-start gap-2">
            {feedback && <Feedback tone="success">{feedback}</Feedback>}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="subtle"
                disabled={status.isFetching}
                onClick={() => {
                  if (status.isError) {
                    void status.refetch();
                    return;
                  }
                  setFeedback('');
                  setAction('save');
                }}
              >
                {status.isFetching
                  ? 'Проверяем…'
                  : status.isError
                    ? 'Повторить проверку'
                    : status.data?.configured
                      ? 'Изменить PIN-код'
                      : 'Задать PIN-код'}
              </Button>
              {status.data?.configured && !status.isError && (
                <Button
                  variant="danger"
                  disabled={status.isFetching}
                  onClick={() => {
                    setFeedback('');
                    setAction('remove');
                  }}
                >
                  Удалить PIN-код
                </Button>
              )}
            </div>
            {status.isError && (
              <Feedback tone="error">Не удалось проверить настройки PIN.</Feedback>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
