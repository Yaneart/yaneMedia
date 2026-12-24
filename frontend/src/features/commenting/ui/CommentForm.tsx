import { useId, useState, type FormEvent } from 'react';
import { Button, Feedback } from '@/shared';
import { commentBodyLimit, normalizeCommentBody, validateCommentBody } from '../model/commentBody';

type CommentFormProps = {
  mode: 'media-edit' | 'media-reply' | 'review-edit';
  label: string;
  initialBody?: string;
  pending: boolean;
  errorMessage?: string;
  onCancel: () => void;
  onSubmit: (body: string) => void;
};

const textareaClass =
  'block w-full resize-y rounded-control border border-border px-3 py-2 text-sm leading-relaxed text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20';

export const commentComposerClass = `${textareaClass} mt-3 bg-surface/70 placeholder:text-text-secondary`;

export function CommentForm({
  mode,
  label,
  initialBody = '',
  pending,
  errorMessage,
  onCancel,
  onSubmit,
}: CommentFormProps) {
  const fieldId = useId();
  const [body, setBody] = useState(initialBody);
  const [validationError, setValidationError] = useState<string | null>(null);
  const review = mode === 'review-edit';
  const reply = mode === 'media-reply';
  const message = validationError ?? errorMessage;
  const idleLabel = review ? 'Сохранить' : reply ? 'Отправить' : 'Опубликовать';
  const pendingLabel = review ? 'Сохраняем…' : 'Отправляем…';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextError = validateCommentBody(body);
    setValidationError(nextError);
    if (!nextError && (review || !pending)) onSubmit(normalizeCommentBody(body));
  }

  return (
    <form onSubmit={submit} className="mt-4">
      <label
        htmlFor={fieldId}
        className={review ? 'sr-only' : 'text-sm font-semibold text-text-primary'}
      >
        {label}
      </label>
      <textarea
        id={fieldId}
        autoFocus={review || reply}
        rows={review ? 5 : reply ? 3 : 4}
        value={body}
        aria-invalid={Boolean(validationError)}
        aria-describedby={message ? `${fieldId}-error` : undefined}
        placeholder={review ? undefined : 'Поделитесь мнением…'}
        onChange={(event) => {
          setBody(event.target.value);
          setValidationError(null);
        }}
        className={`${textareaClass} ${review ? 'bg-control' : 'mt-2 bg-surface/70 placeholder:text-text-secondary'}`}
      />
      {message && (
        <Feedback id={`${fieldId}-error`} tone="error" className="mt-2">
          {message}
        </Feedback>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-text-secondary">
          {Array.from(body).length}/{commentBodyLimit}
        </span>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? pendingLabel : idleLabel}
          </Button>
          <Button variant="text" disabled={pending} onClick={onCancel}>
            Отмена
          </Button>
        </div>
      </div>
    </form>
  );
}
