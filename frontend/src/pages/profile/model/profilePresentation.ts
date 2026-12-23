export function getProfileCountHint(count: number): string {
  return count === 0 ? 'Пока нет' : 'Всего';
}

export function isGeneratedProfileHandle(handle: string): boolean {
  return /^u_[0-9abcdefghjkmnpqrstvwxyz]{26}$/.test(handle);
}
