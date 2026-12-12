import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { setAdminSponsorship } from '@/entities/moderation/api/moderationWorkspaceApi';
import type { AdminUserDetails, SponsorshipTerm } from '@/entities/moderation/model/moderation';
import { formatModerationDate } from '@/entities/moderation/model/moderationPresentation';
import { socialQueryKeys } from '@/features/social-data';
import { Button, Select } from '@/shared';
import type { AdminDecisionRequest } from './AdminDecision';

const terms = [30, 90, 365, 'permanent'] as const;
const options = terms.map((value) => ({
  value: String(value),
  label: value === 'permanent' ? 'Бессрочно' : `${value} дн.`,
}));

export function AdminSponsorship({
  user,
  accountKey,
  decide,
}: {
  user: AdminUserDetails;
  accountKey: string;
  decide: (request: AdminDecisionRequest) => void;
}) {
  const [term, setTerm] = useState<(typeof terms)[number]>(30);
  const client = useQueryClient();
  const sponsor = user.sponsorship;
  const permanent = sponsor?.until === null;
  const action = sponsor ? 'Продлить статус' : 'Выдать статус';

  function run(term: SponsorshipTerm) {
    return async (reason: string) => {
      await setAdminSponsorship(user.id, term, reason);
      void client.invalidateQueries({
        queryKey: socialQueryKeys.publicProfile(user.handle),
        exact: true,
      });
      void client.invalidateQueries({
        queryKey: socialQueryKeys.privateProfile(accountKey),
        exact: true,
      });
    };
  }

  return (
    <section
      aria-label="Статус спонсора"
      className="space-y-3 rounded-control border border-context-border bg-surface-elevated/55 p-4"
    >
      <h3 className="font-semibold text-text-primary">Спонсор</h3>
      <p className="text-sm text-text-secondary">
        {sponsor?.until
          ? `Действует до ${formatModerationDate(sponsor.until)}`
          : permanent
            ? 'Действует бессрочно'
            : 'Статус не выдан'}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        {!permanent && (
          <>
            <div className="grid min-w-36 gap-1">
              <span className="text-sm text-text-secondary">
                {sponsor ? 'Добавить к сроку' : 'Срок действия'}
              </span>
              <Select
                aria-label="Срок статуса спонсора"
                value={String(term)}
                options={options}
                placeholder="Выберите срок"
                allowEmpty={false}
                onChange={(value) => setTerm(terms.find((term) => String(term) === value) ?? 30)}
              />
            </div>
            <Button
              variant="secondary"
              onClick={() =>
                decide({
                  title: `${action} «Спонсор»?`,
                  label: action,
                  description: `@${user.handle} · ${term === 'permanent' ? 'бессрочно' : `${term} дн.`}`,
                  success: sponsor ? 'Статус «Спонсор» продлён.' : 'Статус «Спонсор» выдан.',
                  run: run(term),
                })
              }
            >
              {action}
            </Button>
          </>
        )}
        {sponsor && (
          <Button
            variant="ghost"
            onClick={() =>
              decide({
                title: 'Снять статус «Спонсор»?',
                label: 'Снять статус',
                description: `@${user.handle} потеряет значок, рамку аватара и просмотр без рекламы.`,
                success: 'Статус «Спонсор» снят.',
                run: run('remove'),
              })
            }
          >
            Снять статус
          </Button>
        )}
      </div>
    </section>
  );
}
