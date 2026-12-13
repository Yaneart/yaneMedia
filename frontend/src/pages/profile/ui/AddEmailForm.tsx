import { addEmail } from '@/entities/auth';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@/features/auth-form';
import { Button, Feedback, Input } from '@/shared';
import { ApiClientError } from '@/shared/api';
import { useState } from 'react';

export function AddEmailForm() {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();

  if (!editing) {
    return (
      <div className="grid gap-2">
        {sent && (
          <Feedback tone="success">
            Отправили ссылку на почту. Откройте её в браузере, где вы вошли в этот аккаунт.
          </Feedback>
        )}
        <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
          {sent ? 'Отправить новую ссылку' : 'Добавить почту'}
        </Button>
      </div>
    );
  }

  return (
    <form
      className="grid gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const form = event.currentTarget;
        const fields = new FormData(form);
        const email = String(fields.get('email')).trim().toLowerCase();
        const password = String(fields.get('password'));
        if (password !== fields.get('passwordConfirmation')) {
          setError('Пароли не совпадают.');
          form.querySelector<HTMLInputElement>('[name="passwordConfirmation"]')?.focus();
          return;
        }
        setPending(true);
        setError(undefined);
        try {
          await addEmail({ email, password });
          setSent(true);
          setEditing(false);
        } catch (error) {
          setError(
            error instanceof ApiClientError && error.status === 409
              ? 'Эта почта уже привязана к другому аккаунту.'
              : error instanceof ApiClientError && error.status === 429
                ? 'Подождите минуту и запросите ссылку ещё раз.'
                : 'Не удалось отправить ссылку. Проверьте адрес и повторите попытку.',
          );
        } finally {
          setPending(false);
        }
      }}
    >
      <Input
        label="Почта"
        name="email"
        type="email"
        autoComplete="email"
        maxLength={254}
        required
        disabled={pending}
      />
      <Input
        label="Новый пароль"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        hint={`От ${PASSWORD_MIN_LENGTH} до ${PASSWORD_MAX_LENGTH} символов`}
        required
        disabled={pending}
      />
      <Input
        label="Повторите пароль"
        name="passwordConfirmation"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        required
        disabled={pending}
      />
      {error && <Feedback tone="error">{error}</Feedback>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? 'Отправляем…' : 'Отправить письмо'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setError(undefined);
            setEditing(false);
          }}
        >
          Отмена
        </Button>
      </div>
    </form>
  );
}
