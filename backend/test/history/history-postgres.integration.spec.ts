import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { DatabaseService } from '../../src/database/database.service';
import { historyItems } from '../../src/history/entities/history-item.entity';
import { HistoryRepository } from '../../src/history/history.repository';
import { users } from '../../src/users/entities/user.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { itWithRollback } from '../postgres-transaction';

const describePostgres = process.env.HISTORY_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('history with PostgreSQL', () => {
  itWithRollback('refreshes and clears history for one user only', async (database) => {
    const repository = new HistoryRepository({ db: database } as unknown as DatabaseService);
    const [firstUser, secondUser] = await database
      .insert(users)
      .values([
        {
          displayName: 'First history probe',
          handle: `history_first_${randomUUID().slice(0, 8)}`,
          email: `history-first-${randomUUID()}@example.com`,
          passwordHash: 'unused',
        },
        {
          displayName: 'Second history probe',
          handle: `history_second_${randomUUID().slice(0, 8)}`,
          email: `history-second-${randomUUID()}@example.com`,
          passwordHash: 'unused',
        },
      ])
      .returning({ id: users.id });
    if (!firstUser || !secondUser) throw new Error('Expected two persisted users');

    const sharedRef = `work_${randomUUID()}`;
    const olderRef = `work_${randomUUID()}`;
    await database.insert(mediaWorks).values([
      { mediaRef: sharedRef, type: 'movie', slug: `history-${randomUUID()}` },
      { mediaRef: olderRef, type: 'anime', slug: `history-${randomUUID()}` },
    ]);
    const oldOpenedAt = new Date('2025-01-01T00:00:00.000Z');
    await database.insert(historyItems).values([
      { userId: firstUser.id, mediaRef: sharedRef, openedAt: oldOpenedAt },
      { userId: firstUser.id, mediaRef: olderRef, openedAt: oldOpenedAt },
      { userId: secondUser.id, mediaRef: sharedRef, openedAt: oldOpenedAt },
    ]);

    await repository.upsert(firstUser.id, sharedRef);

    const firstHistory = await repository.findByUserId(firstUser.id);
    expect(firstHistory.map(({ mediaRef }) => mediaRef)).toEqual([sharedRef, olderRef]);
    expect(firstHistory[0].openedAt.getTime()).toBeGreaterThan(oldOpenedAt.getTime());
    await expect(repository.findByUserId(secondUser.id)).resolves.toEqual([
      { mediaRef: sharedRef, openedAt: oldOpenedAt },
    ]);

    const duplicateRows = await database
      .select({ mediaRef: historyItems.mediaRef })
      .from(historyItems)
      .where(and(eq(historyItems.userId, firstUser.id), eq(historyItems.mediaRef, sharedRef)));
    expect(duplicateRows).toHaveLength(1);

    await repository.remove(firstUser.id, olderRef);
    await expect(repository.findByUserId(firstUser.id)).resolves.toEqual([
      expect.objectContaining({ mediaRef: sharedRef }),
    ]);
    await expect(repository.findByUserId(secondUser.id)).resolves.toEqual([
      { mediaRef: sharedRef, openedAt: oldOpenedAt },
    ]);

    await repository.clear(firstUser.id);
    await expect(repository.findByUserId(firstUser.id)).resolves.toEqual([]);
    await expect(repository.findByUserId(secondUser.id)).resolves.toEqual([
      { mediaRef: sharedRef, openedAt: oldOpenedAt },
    ]);
  });
});
