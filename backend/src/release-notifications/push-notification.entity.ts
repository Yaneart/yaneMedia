import {
  char,
  date,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sessions } from '../auth/entities/session.entity';
import { releaseNotifications } from './release-notification.entity';

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    sessionHash: char('session_hash', { length: 64 })
      .primaryKey()
      .references(() => sessions.tokenHash, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    auth: text('auth').notNull(),
    p256dh: text('p256dh').notNull(),
    vapidPublicKey: text('vapid_public_key').notNull(),
  },
  (table) => [unique('push_subscriptions_endpoint_unique').on(table.endpoint)],
);

export const pushDeliveries = pgTable(
  'push_deliveries',
  {
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => releaseNotifications.id, { onDelete: 'cascade' }),
    sessionHash: char('session_hash', { length: 64 })
      .notNull()
      .references(() => pushSubscriptions.sessionHash, { onDelete: 'cascade' }),
    releaseDate: date('release_date').notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.notificationId, table.sessionHash] }),
    index('push_deliveries_available_index').on(table.availableAt),
    index('push_deliveries_subscription_index').on(table.sessionHash),
  ],
);
