import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../users/entities/user.entity';

const userId = (name: string) =>
  uuid(name)
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

export const friendships = pgTable(
  'friendships',
  {
    requesterId: userId('requester_id'),
    recipientId: userId('recipient_id'),
    notificationId: uuid('notification_id').defaultRandom().notNull(),
    notificationRead: boolean('notification_read').default(false).notNull(),
    watchlist: text('watchlist').array().notNull().default([]),
    requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  },
  (t) => [
    check('friendships_distinct_users', sql`${t.requesterId} <> ${t.recipientId}`),
    uniqueIndex('friendships_pair').on(
      sql`least(${t.requesterId}, ${t.recipientId})`,
      sql`greatest(${t.requesterId}, ${t.recipientId})`,
    ),
    index('friendships_requester').on(t.requesterId),
    index('friendships_recipient').on(t.recipientId),
  ],
);

export const sharedWatching = pgTable('shared_watching', {
  userId: userId('user_id').primaryKey(),
});

export const hiddenPresence = pgTable('hidden_presence', {
  userId: userId('user_id').primaryKey(),
});

export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: userId('blocker_id'),
    blockedId: userId('blocked_id'),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    check('user_blocks_distinct_users', sql`${t.blockerId} <> ${t.blockedId}`),
    index('user_blocks_blocked').on(t.blockedId),
  ],
);
