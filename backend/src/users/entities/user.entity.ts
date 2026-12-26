import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { RESERVED_HANDLES } from '../handle';
import { SPONSOR_FRAMES } from '../sponsorship';
import { profileAssets } from '../../profile/profile-asset.entity';

export const userRole = pgEnum('user_role', ['user', 'admin']);
export const sponsorFrame = pgEnum('sponsor_frame', SPONSOR_FRAMES);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    handle: varchar('handle', { length: 30 }).notNull(),
    displayName: varchar('display_name', { length: 50 }).notNull(),
    bio: varchar('bio', { length: 300 }).default('').notNull(),
    avatarAssetId: uuid('avatar_asset_id').references(() => profileAssets.id, {
      onDelete: 'set null',
    }),
    ratingsPublic: boolean('ratings_public').default(false).notNull(),
    favoritesPublic: boolean('favorites_public').default(false).notNull(),
    releaseNotificationsEnabled: boolean('release_notifications_enabled').default(true).notNull(),
    pushNotificationsEnabled: boolean('push_notifications_enabled').default(true).notNull(),
    mutedNotifications: text('muted_notifications').array().notNull().default([]),
    postingRestrictedUntil: timestamp('posting_restricted_until', { withTimezone: true }),
    bannedAt: timestamp('banned_at', { withTimezone: true }),
    bannedUntil: timestamp('banned_until', { withTimezone: true }),
    displayNameChanges: integer('display_name_changes').default(0).notNull(),
    handleChanges: integer('handle_changes').default(0).notNull(),
    displayNameChangeLimit: integer('display_name_change_limit').default(2).notNull(),
    handleChangeLimit: integer('handle_change_limit').default(2).notNull(),
    profileChangesUnlimited: boolean('profile_changes_unlimited').default(false).notNull(),
    role: userRole('role').default('user').notNull(),
    email: varchar('email', { length: 254 }),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    passwordHash: text('password_hash'),
    telegramSubject: text('telegram_subject'),
    registeredWithTelegram: boolean('registered_with_telegram').default(false).notNull(),
    kidsPinHash: text('kids_pin_hash'),
    sponsorSince: timestamp('sponsor_since', { withTimezone: true }),
    sponsorUntil: timestamp('sponsor_until', { withTimezone: true }),
    avatarFrame: sponsorFrame('avatar_frame'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_handle_unique').on(sql`lower(${table.handle})`),
    uniqueIndex('users_email_unique').on(sql`lower(${table.email})`),
    uniqueIndex('users_telegram_subject_unique').on(table.telegramSubject),
    check(
      'users_handle_format_check',
      sql`${table.handle} = lower(${table.handle}) and ${table.handle} ~ '^[a-z0-9_]{3,30}$'`,
    ),
    check(
      'users_handle_not_reserved_check',
      sql`${table.handle} not in (${sql.raw(
        RESERVED_HANDLES.map((handle) => `'${handle}'`).join(', '),
      )})`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
