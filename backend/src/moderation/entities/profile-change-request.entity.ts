import { sql } from 'drizzle-orm';
import { check, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { users } from '../../users/entities/user.entity';
import type { ProfileIdentityField } from '../../users/profile-identity';

export const profileChangeRequests = pgTable(
  'profile_change_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    field: varchar('field', { length: 20 }).$type<ProfileIdentityField>().notNull(),
    value: varchar('value', { length: 50 }).notNull(),
    reason: varchar('reason', { length: 1000 }).notNull(),
    status: varchar('status', { length: 10 })
      .$type<'open' | 'resolved' | 'rejected'>()
      .default('open')
      .notNull(),
    decision: varchar('decision', { length: 1000 }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('profile_change_requests_open_field_unique')
      .on(table.userId, table.field)
      .where(sql`${table.status} = 'open'`),
    index('profile_change_requests_queue_index').on(table.status, table.createdAt, table.id),
    index('profile_change_requests_user_index').on(
      table.userId,
      table.field,
      table.createdAt,
      table.id,
    ),
    check('profile_change_requests_field_check', sql`${table.field} in ('displayName', 'handle')`),
    check(
      'profile_change_requests_decision_check',
      sql`(${table.status} = 'open' and ${table.decision} is null and ${table.decidedAt} is null)
        or (${table.status} in ('resolved', 'rejected') and ${table.decision} is not null and ${table.decidedAt} is not null)`,
    ),
  ],
);
