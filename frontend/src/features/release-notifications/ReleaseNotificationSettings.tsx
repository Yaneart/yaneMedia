import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { accountQueryKey } from '@/entities/auth';
import { CheckIcon } from '@/shared/ui/Icons';
import { Button, Feedback, Skeleton } from '@/shared';
import { NotificationChannels } from './NotificationChannels';
import {
  setNotificationChannel,
  getReleaseNotificationSetting,
  setReleaseNotificationSetting,
} from './api';
import { PushNotificationSettings } from './PushNotificationSettings';
import { TelegramBotSettings } from './TelegramBotSettings';

export function ReleaseNotificationSettings({ accountKey }: { accountKey: string }) {
  const id = useId();
  const queryClient = useQueryClient();
  const queryKey = [...accountQueryKey, accountKey, 'release-notification-setting'];
  const setting = useQuery({
    queryKey,
    queryFn: ({ signal }) => getReleaseNotificationSetting(signal),
    retry: false,
  });
  const change = useMutation({
    mutationFn: setNotificationChannel,
    onSuccess: (value) => {
      if (queryClient.getQueryState(queryKey)) queryClient.setQueryData(queryKey, value);
    },
  });
  const update = useMutation({
    mutationFn: setReleaseNotificationSetting,
    onSuccess: (value) => {
      if (queryClient.getQueryState(queryKey)) queryClient.setQueryData(queryKey, value);
    },
  });
  return (
    <section
      aria-labelledby={id}
      className="grid min-w-0 grid-rows-[auto_1fr] gap-3 rounded-card border border-border bg-surface/40 p-3 sm:p-4 wide:p-5"
    >
      <h2 id={id} className="flex min-h-9 items-center text-heading text-text-primary">
        Уведомления
      </h2>
      <div className="grid content-center">
        <div className="flex flex-wrap gap-2">
          {setting.isPending ? (
            <div
              className="flex-[2_1_24rem]"
              aria-busy="true"
              aria-label="Загружаем настройку уведомлений"
            >
              <Skeleton className="h-12" />
            </div>
          ) : setting.isError ? (
            <Feedback
              tone="error"
              actions={
                <Button variant="subtle" onClick={() => void setting.refetch()}>
                  Повторить
                </Button>
              }
            >
              Не удалось загрузить настройку.
            </Feedback>
          ) : (
            <label className="flex flex-[2_1_24rem] cursor-pointer items-center justify-between gap-3 rounded-control border border-border bg-surface-elevated/55 p-3 transition-[background-color,border-color] hover:border-watermark/50 hover:bg-watermark/10 has-focus-visible:ring-2 has-focus-visible:ring-action/20 motion-reduce:transition-none">
              <span className="text-sm font-semibold text-text-primary">
                Получать уведомления о релизах из избранного
              </span>
              <span className="relative grid size-6 shrink-0 place-items-center">
                <input
                  type="checkbox"
                  className="peer size-6 cursor-pointer appearance-none rounded-full border border-border bg-control outline-none transition-colors checked:border-action checked:bg-action motion-reduce:transition-none"
                  checked={update.isPending ? update.variables : (setting.data?.enabled ?? false)}
                  aria-disabled={update.isPending || change.isPending || undefined}
                  onChange={(event) => {
                    if (!update.isPending && !change.isPending)
                      update.mutate(event.currentTarget.checked);
                  }}
                />
                <span className="pointer-events-none absolute inset-0 grid place-items-center text-action-text opacity-0 transition-opacity peer-checked:opacity-100 motion-reduce:transition-none">
                  <CheckIcon aria-hidden="true" className="size-3.5" />
                </span>
              </span>
            </label>
          )}
          {update.isError && (
            <Feedback className="basis-full" tone="error">
              Не удалось сохранить настройку. Попробуйте ещё раз.
            </Feedback>
          )}
          <PushNotificationSettings key={accountKey} accountKey={accountKey} />
        </div>
        {setting.data && (
          <NotificationChannels
            muted={setting.data.muted ?? []}
            pending={change.isPending ? change.variables : undefined}
            onChange={(value) => {
              if (!update.isPending) change.mutate(value);
            }}
          />
        )}
        {change.isError && (
          <Feedback tone="error">Не удалось сохранить каналы уведомлений.</Feedback>
        )}
        <TelegramBotSettings
          accountKey={accountKey}
          releaseEnabled={setting.data?.enabled ?? false}
        />
      </div>
    </section>
  );
}
