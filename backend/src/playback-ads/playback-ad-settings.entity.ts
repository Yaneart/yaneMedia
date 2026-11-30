import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text } from 'drizzle-orm/pg-core';

export const playbackAdSettings = pgTable(
  'playback_ad_settings',
  {
    id: integer('id').primaryKey(),
    enabled: boolean('enabled').notNull(),
    videoUrls: text('video_urls').array().notNull(),
    clickUrls: text('click_urls').array().$type<(string | null)[]>(),
    prerollEnabled: boolean('preroll_enabled').notNull(),
    midrollEnabled: boolean('midroll_enabled').notNull(),
    skipAfterSeconds: integer('skip_after_seconds').notNull(),
    midrollIntervalMinutes: integer('midroll_interval_minutes').notNull(),
  },
  (table) => [check('playback_ad_settings_singleton', sql`${table.id} = 1`)],
);
