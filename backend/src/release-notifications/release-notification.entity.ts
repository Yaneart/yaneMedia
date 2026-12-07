import { sql } from 'drizzle-orm';
import {
  date,
  index,
  integer,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { mediaWorks } from '../media/registry/media-registry.schema';
import { users } from '../users/entities/user.entity';

export const releaseNotifications = pgTable(
  'release_notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mediaRef: varchar('media_ref', { length: 64 })
      .notNull()
      .references(() => mediaWorks.mediaRef),
    event: varchar('event', { length: 40 }).$type<ReleaseReminderKind>().notNull(),
    eventKey: varchar('event_key', { length: 80 }).notNull(),
    title: varchar('title', { length: 320 }).notNull(),
    posterUrl: varchar('poster_url', { length: 2048 }),
    releaseDate: date('release_date').notNull(),
    season: integer('season'),
    episode: integer('episode'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    clearBatch: uuid('clear_batch'),
  },
  (table) => [
    unique('release_notifications_delivery_unique').on(
      table.userId,
      table.mediaRef,
      table.eventKey,
    ),
    index('release_notifications_inbox_index')
      .on(table.userId, table.createdAt.desc(), table.id.desc())
      .where(sql`${table.clearedAt} is null`),
  ],
);

export type ReleaseReminderKind = 'movie-soon' | 'movie-today' | 'episode-tomorrow';

export const releaseNotificationChecks = pgTable('release_notification_checks', {
  mediaRef: varchar('media_ref', { length: 64 })
    .primaryKey()
    .references(() => mediaWorks.mediaRef, { onDelete: 'cascade' }),
  nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
});
