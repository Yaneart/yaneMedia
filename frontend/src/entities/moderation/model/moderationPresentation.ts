import type { AdminReport, ProfileModerationField, ReportReason } from './moderation';

export const reportStatusLabels: Record<AdminReport['status'], string> = {
  open: 'Открыта',
  resolved: 'Закрыта',
  rejected: 'Отклонена',
};
export const reportReasonLabels: Record<ReportReason, string> = {
  spam: 'Спам',
  abuse: 'Оскорбления',
  hate: 'Разжигание ненависти',
  sexual_content: 'Сексуальный контент',
  violence: 'Насилие',
  spoiler: 'Спойлер',
  other: 'Другое',
};
export const profileFieldLabels: Record<ProfileModerationField, string> = {
  avatar: 'Аватар',
  bio: 'Описание',
  handle: 'Адрес профиля',
  displayName: 'Имя',
};
export const moderationActionLabels: Record<string, string> = {
  review_hide: 'Рецензия скрыта',
  review_restore: 'Рецензия восстановлена',
  comment_hide: 'Комментарий скрыт',
  comment_restore: 'Комментарий восстановлен',
  report_resolve: 'Жалоба закрыта',
  report_reject: 'Жалоба отклонена',
  posting_restrict: 'Публикации ограничены',
  posting_restore: 'Ограничение снято',
  profile_field_remove: 'Поле профиля изменено',
};

const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
export function formatModerationDate(value: string) {
  return dateFormat.format(new Date(value));
}

export function formatModerationDetail(action: string, detail: string | null) {
  if (!detail) return '';
  if (action === 'posting_restrict') return `До ${formatModerationDate(detail)}`;
  if (action === 'profile_field_remove')
    return profileFieldLabels[detail as ProfileModerationField] ?? '';
  return '';
}
