import LockIcon from '@mingcute/react/core-regular/lock';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { login, useAuth } from '@/entities/auth';
import { KidsPinInput } from '@/features/kids-lock/KidsPinInput';
import {
  getKidsPinStatus,
  kidsPinSettingsPath,
  pinErrorMessage,
  verifyKidsPin,
} from '@/features/kids-lock/kidsPin';
import { Button, Feedback, Input } from '@/shared';
import { ApiClientError } from '@/shared/api';

export function KidsLockDialog({
  email,
  message,
  onClose,
  onUnlock,
}: {
  email: string | null;
  message: string;
  onClose: () => void;
  onUnlock: () => void;
}) {
  const { state, setAuthenticated } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [reauthenticate, setReauthenticate] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const needsLogin =
    Boolean(email) &&
    (reauthenticate || (state.status !== 'loading' && state.user?.email !== email));
  const isLockOwner = Boolean(
    email && state.status === 'authenticated' && state.user.email === email,
  );
  const openWithoutPin = useEffectEvent(onUnlock);

  useEffect(() => {
    if (!isLockOwner || reauthenticate) return;
    const controller = new AbortController();
    void getKidsPinStatus(controller.signal).then(
      ({ configured, email: ownerEmail }) => {
        if (!configured && ownerEmail === email && !controller.signal.aborted) openWithoutPin();
      },
      () => {},
    );
    return () => controller.abort();
  }, [email, isLockOwner, reauthenticate]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    if (email && !pending) inputRef.current?.focus();
  }, [email, needsLogin, pending]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="pointer-events-auto fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-sm overflow-auto rounded-card border border-context-border bg-popover p-5 text-text-primary shadow-overlay backdrop:bg-black/60 sm:p-6"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <header className="grid justify-items-center gap-2 text-center">
        <span className="grid size-12 place-items-center rounded-control bg-watermark/15 text-accent-text">
          <LockIcon aria-hidden="true" className="size-6" />
        </span>
        <h2 id={titleId} className="text-heading font-semibold">
          {email ? 'Открыть замок' : 'Настройте PIN-код'}
        </h2>
        <p id={descriptionId} className="text-sm text-text-secondary">
          {email
            ? needsLogin
              ? 'Подтвердите пароль аккаунта, который закрыл замок.'
              : 'Введите четыре цифры, чтобы открыть замок.'
            : message}
        </p>
      </header>
      {email ? (
        <form
          className="mt-4 grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            setPending(true);
            setError('');
            try {
              if (needsLogin) {
                const { user } = await login({ email, password });
                setAuthenticated(user);
                setPassword('');
                setReauthenticate(false);
                return;
              }
              await verifyKidsPin(pin, email);
              onUnlock();
            } catch (error) {
              if (
                !needsLogin &&
                error instanceof ApiClientError &&
                error.code === 'KIDS_PIN_NOT_CONFIGURED'
              ) {
                onUnlock();
              } else if (!needsLogin && error instanceof ApiClientError && error.status === 401) {
                setReauthenticate(true);
              } else {
                setError(
                  pinErrorMessage(
                    error,
                    needsLogin
                      ? 'Не удалось войти. Проверьте пароль.'
                      : 'Не удалось открыть замок.',
                  ),
                );
              }
              if (!needsLogin) setPin('');
            } finally {
              setPending(false);
            }
          }}
        >
          {needsLogin ? (
            <Input
              ref={inputRef}
              label="Пароль от аккаунта"
              type="password"
              autoComplete="current-password"
              minLength={8}
              maxLength={128}
              required
              disabled={pending}
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
            />
          ) : (
            <KidsPinInput inputRef={inputRef} value={pin} onChange={setPin} disabled={pending} />
          )}
          {error && <Feedback tone="error">{error}</Feedback>}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" disabled={pending} onClick={onClose}>
              Остаться
            </Button>
            <Button type="submit" disabled={pending || (!needsLogin && pin.length !== 4)}>
              {needsLogin ? 'Подтвердить' : 'Открыть'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={onClose}>
            Закрыть
          </Button>
          <Link
            to={kidsPinSettingsPath}
            className="inline-flex min-h-11 items-center justify-center rounded-control bg-action px-2 text-center text-sm font-semibold text-action-text hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
          >
            В профиль
          </Link>
        </div>
      )}
    </dialog>
  );
}
