import { writeUserMedia } from '../user-media/user-media-write';
import { Injectable, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { mediaWorks } from '../media/registry/media-registry.schema';
import { users } from '../users/entities/user.entity';
import { releaseNotifications as inbox } from './release-notification.entity';
import { parseInboxCursor } from './inbox-cursor';

const PAGE_SIZE = 30;

@Injectable()
export class ReleaseNotificationsService {
  constructor(private readonly database: DatabaseService) {}

  async getSetting(userId: string) {
    const [setting] = await this.database.db
      .select({ enabled: users.releaseNotificationsEnabled, muted: users.mutedNotifications })
      .from(users)
      .where(eq(users.id, userId));
    if (!setting) throw new NotFoundException();
    return setting;
  }

  async setSetting(userId: string, enabled: boolean) {
    await this.database.db
      .update(users)
      .set({ releaseNotificationsEnabled: enabled })
      .where(eq(users.id, userId));
    return this.getSetting(userId);
  }

  async setChannel(userId: string, channel: string, enabled: boolean) {
    const muted = sql`array_remove(${users.mutedNotifications}, ${channel}::text)`;
    await this.database.db
      .update(users)
      .set({
        mutedNotifications: enabled ? muted : sql`array_append(${muted}, ${channel}::text)`,
      })
      .where(eq(users.id, userId));
    return this.getSetting(userId);
  }

  async list(userId: string, before?: string) {
    const db = this.database.db;
    const visible = and(eq(inbox.userId, userId), isNull(inbox.clearedAt));
    const boundary = before === undefined ? undefined : parseInboxCursor(before);
    const [rows, unread, latest] = await Promise.all([
      db
        .select({
          item: {
            id: inbox.id,
            mediaRef: inbox.mediaRef,
            slug: mediaWorks.slug,
            event: inbox.event,
            title: inbox.title,
            posterUrl: inbox.posterUrl,
            releaseDate: inbox.releaseDate,
            season: inbox.season,
            episode: inbox.episode,
            createdAt: inbox.createdAt,
            readAt: inbox.readAt,
          },
          cursorTime: sql<string>`to_char(${inbox.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(inbox)
        .innerJoin(mediaWorks, eq(mediaWorks.mediaRef, inbox.mediaRef))
        .where(
          and(
            visible,
            boundary &&
              sql`(${inbox.createdAt}, ${inbox.id}) < (${boundary.timestamp}::timestamptz, ${boundary.id}::uuid)`,
          ),
        )
        .orderBy(desc(inbox.createdAt), desc(inbox.id))
        .limit(PAGE_SIZE + 1),
      db
        .select({ count: count() })
        .from(inbox)
        .where(and(visible, isNull(inbox.readAt))),
      db
        .select({ id: inbox.id, createdAt: inbox.createdAt })
        .from(inbox)
        .where(eq(inbox.userId, userId))
        .orderBy(desc(inbox.createdAt), desc(inbox.id))
        .limit(1),
    ]);
    const last = rows[PAGE_SIZE - 1];
    return {
      items: rows.slice(0, PAGE_SIZE).map(({ item }) => item),
      next: rows.length > PAGE_SIZE ? `${last.cursorTime}_${last.item.id}` : null,
      unreadCount: unread[0].count,
      latestDelivery: latest[0] ?? null,
    };
  }

  async markRead(userId: string, id?: string) {
    await writeUserMedia(this.database.db, [], async (tx) =>
      tx
        .update(inbox)
        .set({ readAt: sql`now()` })
        .where(
          and(
            eq(inbox.userId, userId),
            isNull(inbox.clearedAt),
            isNull(inbox.readAt),
            id ? eq(inbox.id, id) : undefined,
          ),
        ),
    );
  }

  async clear(userId: string) {
    const token = randomUUID();
    await writeUserMedia(this.database.db, [], async (tx) =>
      tx
        .update(inbox)
        .set({ clearedAt: sql`now()`, clearBatch: token })
        .where(and(eq(inbox.userId, userId), isNull(inbox.clearedAt))),
    );
    return { token };
  }

  async undoClear(userId: string, token: string) {
    const result = await writeUserMedia(this.database.db, [], async (tx) =>
      tx
        .update(inbox)
        .set({ clearedAt: null, clearBatch: null })
        .where(
          and(
            eq(inbox.userId, userId),
            eq(inbox.clearBatch, token),
            sql`${inbox.clearedAt} >= now() - interval '30 seconds'`,
          ),
        ),
    );
    if (result.rowCount === 0) throw new NotFoundException();
  }
}
