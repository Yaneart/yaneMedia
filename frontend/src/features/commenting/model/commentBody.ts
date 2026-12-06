export const commentBodyLimit = 2000;

export function normalizeCommentBody(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function validateCommentBody(value: string): string | null {
  const body = normalizeCommentBody(value);
  if (!body) return 'Напишите комментарий.';
  if (Array.from(body).length > commentBodyLimit) {
    return `Комментарий не может быть длиннее ${commentBodyLimit} символов.`;
  }
  if (/[<>]/u.test(body)) return 'Используйте обычный текст без угловых скобок.';
  return null;
}
