import { date, pgTable, timestamp, uuid, varchar, primaryKey } from 'drizzle-orm/pg-core';
import { mediaWorks } from '../media/registry/media-registry.schema';
import { releaseNotifications } from '../release-notifications/release-notification.entity';
import { users } from '../users/entities/user.entity';

export type TelegramDeliveryMode = 'off' | 'instant' | 'daily';

export const telegramBotAccounts = pgTable('telegram_bot_accounts', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  chatId: varchar('chat_id', { length: 16 }).unique(),
  linkHash: varchar('link_hash', { length: 64 }).unique(),
  linkExpiresAt: timestamp('link_expires_at', { withTimezone: true }),
  mode: varchar('mode', { length: 8 }).$type<TelegramDeliveryMode>().notNull().default('off'),
  enabledAt: timestamp('enabled_at', { withTimezone: true }),
  lastDigestOn: date('last_digest_on'),
});

export const telegramBotMutes = pgTable(
  'telegram_bot_mutes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => telegramBotAccounts.userId, { onDelete: 'cascade' }),
    mediaRef: varchar('media_ref', { length: 64 })
      .notNull()
      .references(() => mediaWorks.mediaRef),
  },
  (table) => [primaryKey({ columns: [table.userId, table.mediaRef] })],
);

export const telegramBotDeliveries = pgTable(
  'telegram_bot_deliveries',
  {
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => releaseNotifications.id, { onDelete: 'cascade' }),
    releaseDate: date('release_date').notNull(),
  },
  (table) => [primaryKey({ columns: [table.notificationId, table.releaseDate] })],
);
