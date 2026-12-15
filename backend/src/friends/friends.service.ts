import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { users } from '../users/entities/user.entity';
import { friendships as f, userBlocks as b } from './friendship.entity';

export const friendActions = [
  'request',
  'cancel',
  'accept',
  'decline',
  'remove',
  'block',
  'unblock',
] as const;

function between(first: string, second: string) {
  return and(eq(f.requesterId, first), eq(f.recipientId, second));
}

@Injectable()
export class FriendsService {
  constructor(private readonly database: DatabaseService) {}

  async list(id: string) {
    const rows = await this.database.db
      .select({
        userId: sql<string>`case when ${f.requesterId} = ${id} then ${f.recipientId} else ${f.requesterId} end`,
        status: sql<string>`case when ${f.acceptedAt} is not null then 'friends'
        when ${f.requesterId} = ${id} then 'outgoing' else 'incoming' end`,
      })
      .from(f)
      .where(or(eq(f.requesterId, id), eq(f.recipientId, id)))
      .unionAll(
        this.database.db
          .select({
            userId: sql<string>`${b.blockedId}`,
            status: sql<string>`'blocked'`,
          })
          .from(b)
          .where(eq(b.blockerId, id)),
      );
    return { relationships: rows };
  }

  async canInvite(id: string, target: string): Promise<boolean> {
    const [friend] = await this.database.db
      .select({ id: f.requesterId })
      .from(f)
      .where(and(or(between(id, target), between(target, id)), isNotNull(f.acceptedAt)));
    return !!friend;
  }

  async change(id: string, target: string, action: (typeof friendActions)[number]) {
    if (id === target) throw new BadRequestException('Выберите другого пользователя');
    const outgoing = between(id, target);
    const incoming = between(target, id);
    const pair = or(outgoing, incoming);
    const ownBlock = and(eq(b.blockerId, id), eq(b.blockedId, target));

    await this.database.db.transaction(async (tx) => {
      // Serialize both directions even when the pair has no rows yet.
      const key = [id, target].sort().join(':');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const accounts = await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, [id, target]))
        .for('key share');
      if (accounts.length !== 2) throw new NotFoundException('Пользователь не найден');

      if (action === 'block') {
        await tx.delete(f).where(pair);
        await tx.insert(b).values({ blockerId: id, blockedId: target }).onConflictDoNothing();
        return;
      }
      if (action === 'unblock') {
        await tx.delete(b).where(ownBlock);
        return;
      }
      if (action === 'request') {
        const [block] = await tx
          .select()
          .from(b)
          .where(or(ownBlock, and(eq(b.blockerId, target), eq(b.blockedId, id))));
        if (block) throw new ConflictException('Заявка недоступна');
        const result = await tx
          .insert(f)
          .values({ requesterId: id, recipientId: target })
          .onConflictDoNothing();
        if (!result.rowCount) throw new ConflictException('Заявка или дружба уже существует');
        return;
      }
      const pending = and(action === 'cancel' ? outgoing : incoming, isNull(f.acceptedAt));
      const result =
        action === 'accept'
          ? await tx
              .update(f)
              .set({ acceptedAt: sql`now()` })
              .where(pending)
          : await tx
              .delete(f)
              .where(action === 'remove' ? and(pair, isNotNull(f.acceptedAt)) : pending);
      if (!result.rowCount) throw new NotFoundException('Заявка или дружба не найдена');
    });
  }
}
