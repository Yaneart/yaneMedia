export function isAccountVerified(
  account?: {
    emailVerifiedAt?: Date | null;
    telegramSubject?: string | null;
  } | null,
): boolean {
  return Boolean(account?.emailVerifiedAt || account?.telegramSubject);
}
