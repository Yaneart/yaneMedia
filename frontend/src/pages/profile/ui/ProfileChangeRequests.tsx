import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { accountQueryKey } from '@/entities/auth';
import {
  getProfileChangeRequests,
  requestProfileChange,
} from '@/entities/moderation/api/moderationWorkspaceApi';
import type { ProfileIdentityField } from '@/entities/moderation/model/moderation';
import { profileFieldLabels } from '@/entities/moderation/model/moderationPresentation';
import type { PrivateProfile } from '@/entities/profile';
import { normalizeModerationDecision } from '@/features/content-moderation/model/contentModeration';
import { Button, ConfirmDialog, Feedback, Input } from '@/shared';
import { ApiClientError } from '@/shared/api';
import {
  normalizeProfileHandle,
  normalizeProfileText,
  validateProfileForm,
} from '../model/profileForm';

const fields = [
  { key: 'displayName', label: 'Запросить смену имени' },
  { key: 'handle', label: 'Запросить смену ID' },
] as const;

const statuses = { open: 'На рассмотрении', resolved: 'Рассмотрена', rejected: 'Отклонена' };

export function ProfileChangeRequests({
  accountKey,
  profile,
}: {
  accountKey: string;
  profile: PrivateProfile;
}) {
  const client = useQueryClient();
  const key = [...accountQueryKey, accountKey, 'profile-change-requests'];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getProfileChangeRequests(signal),
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
  });
  const [field, setField] = useState<ProfileIdentityField | null>(null);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const reasonId = useId();
  const mutation = useMutation({
    mutationFn: requestProfileChange,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key });
      setField(null);
      setSent(true);
    },
  });

  const available = fields.filter(({ key: fieldKey }) => profile.remainingChanges[fieldKey] === 0);
  const requests = query.data ?? [];
  if (!available.length && !requests.length) return null;

  function submit(activeField: ProfileIdentityField) {
    const next =
      activeField === 'handle' ? normalizeProfileHandle(value) : normalizeProfileText(value);
    const invalid = validateProfileForm({
      displayName: profile.displayName,
      handle: profile.handle,
      bio: '',
      ratingsPublic: false,
      favoritesPublic: false,
      [activeField]: next,
    })[activeField];
    const text = normalizeModerationDecision(reason);
    if (invalid || next === profile[activeField]) {
      setError(invalid ?? 'Укажите новое значение.');
    } else if (!text || /[<>]/u.test(text)) {
      setError('Опишите причину смены обычным текстом.');
    } else {
      setError('');
      mutation.mutate({ field: activeField, value: next, reason: text });
    }
  }

  return (
    <div className="mt-4 space-y-3 border-t border-context-border pt-4">
      {requests.length > 0 && (
        <ul className="space-y-2">
          {requests.map((request) => (
            <li
              key={request.id}
              className="rounded-control border border-context-border px-3 py-2 text-sm"
            >
              <p className="wrap-anywhere font-semibold text-text-primary">
                {profileFieldLabels[request.field]} · {request.field === 'handle' && '@'}
                {request.value}
              </p>
              <p className="wrap-anywhere whitespace-pre-wrap text-text-secondary">
                {statuses[request.status]}
                {request.decision && ` · ${request.decision}`}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {available.map(({ key: fieldKey, label }) =>
          requests.some(
            (request) => request.field === fieldKey && request.status === 'open',
          ) ? null : (
            <Button
              key={fieldKey}
              variant="secondary"
              disabled={query.isPending}
              onClick={() => {
                mutation.reset();
                setSent(false);
                setError('');
                setValue('');
                setReason('');
                setField(fieldKey);
              }}
            >
              {label}
            </Button>
          ),
        )}
      </div>
      {sent && <Feedback tone="success">Заявка отправлена.</Feedback>}
      {field && (
        <ConfirmDialog
          title={field === 'handle' ? 'Заявка на смену ID' : 'Заявка на смену имени'}
          confirmLabel="Отправить заявку"
          pending={mutation.isPending}
          error={
            error ||
            (mutation.error instanceof ApiClientError
              ? mutation.error.message
              : mutation.isError
                ? 'Не удалось отправить заявку.'
                : undefined)
          }
          onConfirm={() => submit(field)}
          onCancel={() => setField(null)}
          fields={
            <div className="mt-4 space-y-2">
              <Input
                label={field === 'handle' ? 'Новый ID' : 'Новое имя'}
                value={value}
                maxLength={field === 'handle' ? 30 : 50}
                disabled={mutation.isPending}
                onChange={(event) => setValue(event.target.value)}
              />
              <label htmlFor={reasonId} className="block text-sm font-medium">
                Причина смены
              </label>
              <textarea
                id={reasonId}
                rows={3}
                maxLength={1000}
                value={reason}
                disabled={mutation.isPending}
                onChange={(event) => setReason(event.target.value)}
                className="w-full resize-y rounded-control border border-border bg-control px-3 py-2 text-sm"
              />
            </div>
          }
        >
          Администратор рассмотрит заявку и сможет изменить поле или открыть дополнительные смены.
        </ConfirmDialog>
      )}
    </div>
  );
}
