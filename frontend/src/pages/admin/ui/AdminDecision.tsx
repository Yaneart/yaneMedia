import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import {
  normalizeModerationDecision,
  validateModerationDecision,
} from '@/features/content-moderation/model/contentModeration';
import { ConfirmDialog } from '@/shared';
import { ApiClientError } from '@/shared/api';

import { adminQueryKey } from '../model/adminWorkspace';

export type AdminDecisionRequest = {
  title: string;
  label: string;
  success: string;
  authorCanSee?: boolean;
  description?: ReactNode;
  run: (reason: string) => Promise<void>;
};

export function AdminDecision({
  request,
  accountKey,
  onClose,
  onSuccess,
}: {
  request: AdminDecisionRequest;
  accountKey: string;
  onClose: () => void;
  onSuccess: (message: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: request.run,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: adminQueryKey(accountKey) });
      onSuccess(request.success);
    },
  });

  return (
    <ConfirmDialog
      title={request.title}
      confirmLabel={request.label}
      pending={mutation.isPending}
      error={
        error ||
        (mutation.isError
          ? mutation.error instanceof ApiClientError
            ? mutation.error.message
            : 'Не удалось сохранить решение.'
          : undefined)
      }
      onCancel={onClose}
      onConfirm={() => {
        if (mutation.isPending) return;
        const text = normalizeModerationDecision(reason);
        const validation = validateModerationDecision(text);
        if (validation) {
          setError(text ? validation : 'Укажите причину решения.');
          input.current?.focus();
          return;
        }
        mutation.mutate(text);
      }}
      fields={
        <div className="grid gap-2 pt-3">
          <label htmlFor={id} className="font-semibold">
            {request.authorCanSee ? 'Причина для пользователя' : 'Служебная причина'}
          </label>
          <textarea
            id={id}
            ref={input}
            rows={3}
            required
            aria-invalid={!!error}
            aria-describedby={`${id}-hint`}
            maxLength={1000}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setError('');
              mutation.reset();
            }}
            disabled={mutation.isPending}
            className="w-full resize-y rounded-control border border-border bg-surface p-3 text-base text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
          />
          <p id={`${id}-hint`} className="text-sm text-text-secondary">
            {request.authorCanSee
              ? 'Пользователь увидит причину в уведомлениях модерации.'
              : 'Причина сохранится в журнале модерации.'}
          </p>
        </div>
      }
    >
      {request.description}
    </ConfirmDialog>
  );
}
