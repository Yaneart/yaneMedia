import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';

import { moderateContent, type PublicationTarget } from '@/entities/moderation';
import { describeSocialAccessError } from '@/features/social-access';
import { ConfirmDialog } from '@/shared';
import {
  normalizeModerationDecision,
  validateModerationDecision,
} from '../model/contentModeration';

type ContentModerationFormProps = {
  target: PublicationTarget;
  onCancel: () => void;
  onSuccess: () => void;
};

export function ContentModerationForm({ target, onCancel, onSuccess }: ContentModerationFormProps) {
  const id = useId();
  const decisionRef = useRef<HTMLTextAreaElement>(null);
  const subject = target.type === 'review' ? 'рецензию' : 'комментарий';
  const [decision, setDecision] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: () =>
      moderateContent({ target, action: 'hide', decision: normalizeModerationDecision(decision) }),
    onSuccess,
  });

  const error = mutation.isError
    ? describeSocialAccessError(mutation.error, 'Не удалось скрыть материал. Попробуйте снова.')
        .message
    : undefined;

  const submit = () => {
    if (mutation.isPending) return;

    const nextError = validateModerationDecision(decision);
    setValidationError(nextError);
    if (nextError) {
      decisionRef.current?.focus();
      return;
    }
    mutation.mutate();
  };

  return (
    <ConfirmDialog
      title={`Скрыть ${subject}?`}
      confirmLabel={mutation.isPending ? 'Скрываем…' : `Скрыть ${subject}`}
      pending={mutation.isPending}
      error={error}
      onCancel={onCancel}
      onConfirm={submit}
      fields={
        <div className="mt-4">
          <label htmlFor={id} className="block text-sm font-semibold text-text-primary">
            Причина скрытия
          </label>
          <textarea
            ref={decisionRef}
            id={id}
            rows={3}
            maxLength={1000}
            value={decision}
            disabled={mutation.isPending}
            aria-invalid={Boolean(validationError)}
            aria-describedby={validationError ? `${id}-error` : undefined}
            onChange={(event) => {
              setDecision(event.target.value);
              setValidationError(null);
              mutation.reset();
            }}
            className={`mt-2 block w-full resize-y rounded-control border bg-surface px-3 py-2 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20 ${validationError ? 'border-error' : 'border-border'}`}
          />
          <div className="mt-1 flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1">
            {validationError && (
              <p id={`${id}-error`} role="alert" className="mr-auto text-caption text-error">
                {validationError}
              </p>
            )}
            <span className="text-caption text-text-secondary tabular-nums">
              {Array.from(decision).length}/1000
            </span>
          </div>
        </div>
      }
    >
      Причина сохранится в журнале модерации и будет доступна автору.
    </ConfirmDialog>
  );
}
