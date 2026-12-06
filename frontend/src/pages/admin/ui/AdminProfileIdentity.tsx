import { useEffect, useRef, useState } from 'react';
import { decideProfileIdentity } from '@/entities/moderation/api/moderationWorkspaceApi';
import type {
  AdminUserDetails,
  ProfileIdentityAction,
  ProfileIdentityField,
} from '@/entities/moderation/model/moderation';
import { profileFieldLabels } from '@/entities/moderation/model/moderationPresentation';
import { Button, Input, Select } from '@/shared';
import {
  DISPLAY_NAME_EMOJI_ERROR,
  DISPLAY_NAME_WITHOUT_EMOJI_PATTERN,
} from '@/shared/lib/displayName';
import type { AdminDecisionRequest } from './AdminDecision';

const fieldOptions = [
  { value: 'displayName', label: 'Имя' },
  { value: 'handle', label: 'ID профиля' },
];
const editOption = { value: 'edit', label: 'Изменить вручную' };
const actions = [
  editOption,
  { value: 'grant', label: 'Выдать дополнительные смены' },
  { value: 'unlimited', label: 'Разрешить безлимитные смены' },
];
const attemptOptions = [1, 2, 3].map((attempts) => ({
  value: String(attempts),
  label: `+${attempts}`,
}));

export function AdminProfileIdentity({
  user,
  linkedRequest,
  decide,
}: {
  user: AdminUserDetails;
  linkedRequest?: AdminUserDetails['profileChangeRequests'][number];
  decide: (decision: AdminDecisionRequest) => void;
}) {
  const [field, setField] = useState<ProfileIdentityField>(
    linkedRequest?.field ?? user.profileChangeRequests[0]?.field ?? 'displayName',
  );
  const [action, setAction] = useState('edit');
  const [attempts, setAttempts] = useState<1 | 2 | 3>(1);
  const [draft, setDraft] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const linkedRequestId = linkedRequest?.id;
  const request = user.profileChangeRequests.find((item) => item.field === field);
  const remaining = user.remainingChanges[field];
  const activeAction = remaining === null ? 'edit' : action;
  const value = draft ?? request?.value ?? '';
  const nameError =
    field === 'displayName' && !DISPLAY_NAME_WITHOUT_EMOJI_PATTERN.test(value)
      ? DISPLAY_NAME_EMOJI_ERROR
      : undefined;

  useEffect(() => {
    if (!linkedRequestId) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'nearest' });
  }, [linkedRequestId]);

  function confirm(
    input: ProfileIdentityAction,
    label: string,
    description: string,
    success: string,
  ) {
    decide({
      title: `${label}?`,
      label,
      description,
      success,
      authorCanSee: true,
      run: (reason) => decideProfileIdentity(user.id, { ...input, requestId: request?.id }, reason),
    });
  }

  function apply() {
    if (activeAction === 'grant') {
      confirm(
        { field, action: 'grant', attempts },
        'Выдать смены',
        `К лимиту поля «${profileFieldLabels[field]}» добавится +${attempts}.`,
        'Дополнительные смены выданы.',
      );
    } else if (activeAction === 'unlimited') {
      confirm(
        { field, action: 'unlimited' },
        'Снять лимит',
        'Пользователь сможет менять имя и ID без лимита.',
        'Лимит смен снят.',
      );
    } else {
      confirm(
        { field, action: 'edit', value },
        field === 'handle' ? 'Изменить ID' : 'Изменить имя',
        field === 'handle'
          ? `Новый ID — @${value.trim()}. Старая ссылка на профиль перестанет открываться.`
          : `Новое имя — «${value.trim()}».`,
        'Данные профиля обновлены.',
      );
    }
  }

  return (
    <section className="space-y-3 rounded-control border border-context-border bg-surface-elevated/55 p-4">
      <h3 ref={heading} tabIndex={-1} className="scroll-mt-20 font-semibold text-text-primary">
        Смена имени и ID
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-sm text-text-secondary">Какое поле изменить</p>
          <Select
            aria-label="Поле имени или ID"
            value={field}
            options={fieldOptions}
            placeholder="Выберите поле"
            allowEmpty={false}
            matchMenuWidth
            onChange={(next) => {
              if (next === 'displayName' || next === 'handle') {
                setField(next);
                setDraft(null);
              }
            }}
          />
        </div>
        <div className="space-y-1.5">
          <p className="text-sm text-text-secondary">Действие</p>
          <Select
            aria-label="Действие со сменой профиля"
            value={activeAction}
            options={remaining === null ? [editOption] : actions}
            placeholder="Выберите действие"
            allowEmpty={false}
            matchMenuWidth
            onChange={(next) => {
              if (next) setAction(next);
            }}
          />
        </div>
      </div>
      <p className="text-sm text-text-secondary">
        {remaining === null ? 'Доступны смены без лимита.' : `Осталось смен: ${remaining}`}
      </p>
      {request && (
        <div className="space-y-1 rounded-control border border-context-border bg-surface p-3 text-sm">
          <p className="wrap-anywhere font-semibold text-text-primary">
            Заявка на рассмотрении · {field === 'handle' && '@'}
            {request.value}
          </p>
          <p className="wrap-anywhere whitespace-pre-wrap text-text-secondary">{request.reason}</p>
        </div>
      )}
      {activeAction === 'edit' && (
        <Input
          label={field === 'handle' ? 'Новый ID' : 'Новое имя'}
          value={value}
          error={nameError}
          maxLength={field === 'handle' ? 30 : 50}
          onChange={(event) => setDraft(event.target.value)}
        />
      )}
      {activeAction === 'grant' && (
        <Select
          aria-label="Число дополнительных смен"
          value={String(attempts)}
          options={attemptOptions}
          placeholder="Выберите число смен"
          allowEmpty={false}
          onChange={(next) => {
            if (next === '1' || next === '2' || next === '3')
              setAttempts(Number(next) as 1 | 2 | 3);
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={activeAction === 'edit' && (!value.trim() || Boolean(nameError))}
          onClick={apply}
        >
          {activeAction === 'grant'
            ? 'Выдать смены'
            : activeAction === 'unlimited'
              ? 'Снять лимит'
              : 'Изменить'}
        </Button>
        {request && (
          <Button
            variant="ghost"
            onClick={() =>
              confirm(
                { field, action: 'reject' },
                'Отклонить заявку',
                'Пользователь увидит причину отказа в профиле.',
                'Заявка отклонена.',
              )
            }
          >
            Отклонить заявку
          </Button>
        )}
      </div>
    </section>
  );
}
