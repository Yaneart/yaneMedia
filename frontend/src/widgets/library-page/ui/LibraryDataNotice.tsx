import { Feedback, Button } from '@/shared';

export type LibraryDataNoticeProps = {
  partial: boolean;
  stale: boolean;
  refreshFailed?: boolean;
  message?: string;
  onRetry: () => void;
};

export function LibraryDataNotice({
  partial,
  stale,
  refreshFailed = false,
  onRetry,
  message,
}: LibraryDataNoticeProps) {
  if (!partial && !stale && !refreshFailed) {
    return null;
  }

  const defaultMessage = refreshFailed
    ? 'Не удалось обновить медиатеку. Показаны сохранённые данные.'
    : partial
      ? 'Часть сохранённых произведений временно недоступна. Показаны доступные данные.'
      : 'Показана сохранённая версия медиатеки. Данные могут обновиться позже.';

  return (
    <Feedback
      tone={refreshFailed ? 'error' : 'info'}
      className="mb-5"
      actions={
        <Button size="small" variant="secondary" onClick={onRetry}>
          {refreshFailed ? 'Повторить' : 'Обновить'}
        </Button>
      }
    >
      {message ?? defaultMessage}
    </Feedback>
  );
}
