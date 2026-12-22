import { writeUserMedia } from '../user-media/user-media-write';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { historyItems } from './entities/history-item.entity';

@Injectable()
export class HistoryRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  findByUserId(userId: string) {
    return this.databaseService.db
      .select({ mediaRef: historyItems.mediaRef, openedAt: historyItems.openedAt })
      .from(historyItems)
      .where(eq(historyItems.userId, userId))
      .orderBy(desc(historyItems.openedAt), asc(historyItems.mediaRef));
  }

  async upsert(userId: string, mediaRef: string): Promise<void> {
    await writeUserMedia(this.databaseService.db, [mediaRef], async (tx, [ref]) => {
      await tx
        .insert(historyItems)
        .values({ userId, mediaRef: ref })
        .onConflictDoUpdate({
          target: [historyItems.userId, historyItems.mediaRef],
          set: { openedAt: sql`greatest(history_items.opened_at, clock_timestamp())` },
        });
    });
  }

  async remove(userId: string, mediaRef: string): Promise<void> {
    await writeUserMedia(this.databaseService.db, [mediaRef], async (tx, [ref]) => {
      await tx
        .delete(historyItems)
        .where(and(eq(historyItems.userId, userId), eq(historyItems.mediaRef, ref)));
    });
  }

  async clear(userId: string): Promise<void> {
    await writeUserMedia(this.databaseService.db, [], async (tx) => {
      await tx.delete(historyItems).where(eq(historyItems.userId, userId));
    });
  }
}
