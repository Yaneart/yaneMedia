import { ForbiddenException } from '@nestjs/common';

type VerificationAccount = {
  emailVerifiedAt?: Date | null;
  telegramSubject?: string | null;
};

export function isAccountVerified(account?: VerificationAccount | null): boolean {
  return Boolean(account?.emailVerifiedAt || account?.telegramSubject);
}

export function assertCanPublish(author: VerificationAccount): void {
  if (!isAccountVerified(author)) {
    throw new ForbiddenException({
      code: 'EMAIL_VERIFICATION_REQUIRED',
      message: 'Подтвердите email перед публикацией',
    });
  }
}
