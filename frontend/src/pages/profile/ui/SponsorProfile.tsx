import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { updateAvatarFrame } from '@/entities/profile/api/profileApi';
import type { PrivateProfile } from '@/entities/profile';
import { sponsorFrames, type SponsorFrame } from '@/entities/profile/model/sponsorship';
import { AvatarFrame, AvatarImage } from '@/entities/profile/ui/AvatarFrame';
import { SponsorBadge } from '@/entities/profile/ui/SponsorBadge';
import { invalidateAfterSocialMutation, socialQueryKeys } from '@/features/social-data';
import { ApiClientError } from '@/shared/api';
import { Button, Feedback, IconButton, Popover } from '@/shared';
import { CheckIcon, CloseIcon } from '@/shared/ui/Icons';
import { getProfileInitial } from '../model/profilePresentation';

const frameOptions = Object.keys(sponsorFrames) as SponsorFrame[];
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' });

export function SponsorProfile({
  profile,
  accountKey,
  legacyOpen,
  onCloseLegacy,
}: {
  profile: PrivateProfile;
  accountKey: string;
  legacyOpen: boolean;
  onCloseLegacy: () => void;
}) {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const key = socialQueryKeys.privateProfile(accountKey);
  const frame = profile.avatarFrame ?? null;
  const initial = getProfileInitial(profile.displayName, profile.handle);

  function setCachedFrame(avatarFrame: PrivateProfile['avatarFrame']) {
    client.setQueryData<PrivateProfile>(key, (current) =>
      current ? { ...current, avatarFrame } : current,
    );
  }

  const save = useMutation({
    mutationFn: updateAvatarFrame,
    onMutate: async (option) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      const previousFrame = client.getQueryData<PrivateProfile>(key)?.avatarFrame;
      setCachedFrame(option ?? undefined);
      return { previousFrame };
    },
    onSuccess: async (saved) => {
      setCachedFrame(saved.avatarFrame);
      await invalidateAfterSocialMutation(client, {
        type: 'profile',
        handles: [profile.handle, saved.handle],
      });
    },
    onError: (error, _option, context) => {
      if (context) setCachedFrame(context.previousFrame);
      if (error instanceof ApiClientError && error.status === 403) {
        void client.invalidateQueries({ queryKey: key });
      }
    },
  });

  return (
    <Popover
      open={open || legacyOpen}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && legacyOpen) onCloseLegacy();
      }}
      trigger={<SponsorBadge expandable />}
      triggerLabel="Спонсор"
      triggerVariant="bare"
      triggerSize="custom"
      triggerClassName="group min-h-11 rounded-pill hover:brightness-110"
      align="start"
      restoreFocusOnClose
      focusPanelOnOpen
      panelClassName="w-106 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-overlay border-context-border bg-popover p-3.5"
    >
      {(close) => (
        <div className="grid gap-3">
          <div className="-mt-1 flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-text-primary">Рамка аватара</h2>
            <IconButton aria-label="Закрыть" size="small" variant="ghost" onClick={close}>
              <CloseIcon aria-hidden="true" className="size-4" />
            </IconButton>
          </div>
          <div
            role="group"
            aria-label="Рамка аватара"
            className="grid grid-cols-3 gap-1 min-[420px]:grid-cols-5"
          >
            {[null, ...frameOptions].map((option) => (
              <Button
                key={option ?? 'none'}
                variant="bare"
                size="custom"
                aria-pressed={frame === option}
                aria-disabled={save.isPending || frame === option}
                className="relative min-w-0 flex-col gap-1.5 rounded-control border border-transparent py-2 text-xs text-text-secondary hover:bg-interactive-hover hover:text-text-primary aria-pressed:border-[#d59b48] aria-pressed:bg-[#d59b48]/12 aria-pressed:text-text-primary"
                onClick={() => {
                  if (!save.isPending && frame !== option) save.mutate(option);
                }}
              >
                <span aria-hidden="true" className="relative size-12 shrink-0 text-lg">
                  <AvatarFrame frame={option ?? undefined}>
                    <AvatarImage
                      key={profile.avatarUrl}
                      url={profile.avatarUrl}
                      initial={initial}
                    />
                  </AvatarFrame>
                  {frame === option && (
                    <span className="absolute -right-1 bottom-0 grid size-4 place-items-center rounded-full bg-[#f2cd7b] text-[#432909]">
                      <CheckIcon color="currentColor" className="size-3" />
                    </span>
                  )}
                </span>
                <span className="min-w-0 text-center">
                  {option ? sponsorFrames[option].label : 'Без рамки'}
                </span>
              </Button>
            ))}
          </div>
          <p className="grid gap-0.5 border-t border-context-border pt-2.5 text-caption text-text-secondary">
            <span className="font-semibold text-text-primary">Без рекламы yaneMedia</span>
            <span>
              {profile.sponsorUntil
                ? `До ${dateFormat.format(new Date(profile.sponsorUntil))}`
                : 'Бессрочно'}
            </span>
          </p>
          <span role="status" className="sr-only">
            {save.isPending ? 'Сохраняем рамку…' : save.isSuccess ? 'Рамка сохранена.' : ''}
          </span>
          {save.isError && (
            <Feedback tone="error" compact>
              {save.error instanceof ApiClientError && save.error.status === 429
                ? 'Слишком много попыток. Подождите минуту и попробуйте снова.'
                : 'Не удалось сохранить рамку. Попробуйте ещё раз.'}
            </Feedback>
          )}
        </div>
      )}
    </Popover>
  );
}
