import { boolean, index, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core';

export const playbackAdPlacements = ['preroll', 'midroll'] as const;
export const playbackAdOutcomes = ['skip', 'complete', 'error'] as const;
export const playbackAdPlacement = pgEnum('playback_ad_placement', playbackAdPlacements);
export const playbackAdOutcome = pgEnum('playback_ad_outcome', playbackAdOutcomes);

export const playbackAdClips = pgTable('playback_ad_clips', {
  id: text('id').primaryKey(),
  videoUrl: text('video_url').notNull(),
});

export const playbackAdImpressions = pgTable(
  'playback_ad_impressions',
  {
    id: uuid('id').primaryKey(),
    clipId: text('clip_id')
      .notNull()
      .references(() => playbackAdClips.id),
    placement: playbackAdPlacement('placement').notNull(),
    started: boolean('started').notNull(),
    outcome: playbackAdOutcome('outcome'),
  },
  (table) => [index('playback_ad_impressions_clip_idx').on(table.clipId)],
);
