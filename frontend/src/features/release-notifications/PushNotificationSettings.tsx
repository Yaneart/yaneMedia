import { Button, Feedback } from '@/shared';
import { CheckIcon } from '@/shared/ui/Icons';
import { usePushNotifications } from './usePushNotifications';

export function PushNotificationSettings({ accountKey }: { accountKey: string }) {
  const { settings, checked, change, pending, error } = usePushNotifications(accountKey);
  if (settings.isError) {
    return (
      <Feedback
        className="basis-full"
        tone="error"
        actions={
          <Button variant="subtle" onClick={() => void settings.refetch()}>
            Повторить
          </Button>
        }
      >
        Не удалось загрузить настройку push-уведомлений.
      </Feedback>
    );
  }
  if (!settings.data?.publicKey) return null;
  return (
    <>
      <label className="flex flex-[1_1_13rem] cursor-pointer items-center justify-between gap-3 rounded-control border border-border bg-surface-elevated/55 p-3 transition-[background-color,border-color] hover:border-watermark/50 hover:bg-watermark/10 has-focus-visible:ring-2 has-focus-visible:ring-action/20 motion-reduce:transition-none">
        <span className="text-sm font-semibold text-text-primary">Push-уведомления</span>
        <span className="relative grid size-6 shrink-0 place-items-center">
          <input
            type="checkbox"
            className="peer size-6 cursor-pointer appearance-none rounded-full border border-border bg-control outline-none transition-colors checked:border-action checked:bg-action motion-reduce:transition-none"
            checked={checked}
            aria-disabled={pending || undefined}
            onChange={(event) => {
              if (!pending) void change(event.currentTarget.checked);
            }}
          />
          <span className="pointer-events-none absolute inset-0 grid place-items-center text-action-text opacity-0 transition-opacity peer-checked:opacity-100 motion-reduce:transition-none">
            <CheckIcon aria-hidden="true" className="size-3.5" />
          </span>
        </span>
      </label>
      {error && (
        <Feedback className="basis-full" tone="error">
          {error}
        </Feedback>
      )}
    </>
  );
}
