import { ForbiddenException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { users } from './entities/user.entity';

type Transaction = Parameters<Parameters<DatabaseService['db']['transaction']>[0]>[0];

export async function requirePostingAllowed(transaction: Transaction, userId: string) {
  const [user] = await transaction
    .select({ until: users.postingRestrictedUntil })
    .from(users)
    .where(eq(users.id, userId))
    .for('share');
  if (user?.until && user.until > new Date()) {
    throw new ForbiddenException({
      code: 'POSTING_RESTRICTED',
      message:
        'Публикация временно ограничена. Причина указана в разделе «Уведомления модерации» в профиле.',
    });
  }
}
