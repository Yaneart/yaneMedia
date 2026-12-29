import { BadRequestException } from '@nestjs/common';
import { lockUserMedia, resolveWriteRefs } from './user-media-write';
import { inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { continueWatchingItems } from '../continue-watching/entities/continue-watching-item.entity';
import { favorites } from '../favorites/entities/favorite.entity';
import { historyItems } from '../history/entities/history-item.entity';
import { ratings } from '../ratings/entities/rating.entity';
import { reviews } from '../reviews/entities/review.entity';
import { releaseNotifications } from '../release-notifications/release-notification.entity';
import { users } from '../users/entities/user.entity';

export interface MediaRefMapping {
  sourceMediaRef: string;
  canonicalMediaRef: string;
}

type Database = NodePgDatabase;
type UserMediaDatabase = Parameters<Parameters<Database['transaction']>[0]>[0];

function isMove({ sourceMediaRef, canonicalMediaRef }: MediaRefMapping) {
  return sourceMediaRef !== canonicalMediaRef;
}

export async function canonicalizeUserMedia(
  database: Database,
  mappings: readonly MediaRefMapping[],
  userId: string,
) {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new BadRequestException('User ID is required');
  }
  return canonicalize(database, mappings, userId);
}

export function canonicalizeAllUsersMedia(
  database: Database,
  mappings: readonly MediaRefMapping[],
) {
  return canonicalize(database, mappings, null);
}

async function canonicalize(
  database: Database,
  mappings: readonly MediaRefMapping[],
  userId: string | null,
) {
  if (!mappings.some(isMove)) return mappings;

  return database.transaction(async (tx) => {
    await lockUserMedia(tx, 'merge');
    const refs = await resolveWriteRefs(
      tx,
      mappings.map((m) => m.canonicalMediaRef),
    );
    const current = mappings.map((m, i) => ({ ...m, canonicalMediaRef: refs[i] }));
    await moveMedia(tx, current, userId);
    return current;
  });
}

export function canonicalizeAllUsersMediaInTransaction(
  transaction: UserMediaDatabase,
  mappings: readonly MediaRefMapping[],
) {
  return moveMedia(transaction, mappings, null);
}

async function moveMedia(
  transaction: UserMediaDatabase,
  mappings: readonly MediaRefMapping[],
  userId: string | null,
): Promise<void> {
  // Group only after the caller has rechecked destinations under the merge lock.
  const grouped = new Map<string, Set<string>>();
  for (const mapping of mappings) {
    if (!isMove(mapping)) continue;
    const { sourceMediaRef, canonicalMediaRef } = mapping;
    const sources = grouped.get(canonicalMediaRef) ?? new Set<string>();
    sources.add(sourceMediaRef);
    grouped.set(canonicalMediaRef, sources);
  }
  if (grouped.size === 0) return;

  if (userId !== null) {
    await transaction.execute(sql`select 1 from ${users} where ${users.id} = ${userId} for update`);
  }

  for (const [canonicalMediaRef, sourceRefs] of grouped) {
    const sources = [...sourceRefs];
    const mediaRefs = [canonicalMediaRef, ...sources];
    const owner = userId !== null ? sql`and user_id = ${userId}` : sql``;
    // Only consume deleted source rows. Compare timestamps in PostgreSQL at full precision.
    await transaction.execute(sql`
      with moved as (
        delete from ${historyItems} where ${inArray(historyItems.mediaRef, sources)} ${owner} returning *
      )
      insert into ${historyItems} (user_id, media_ref, opened_at)
      select user_id, ${canonicalMediaRef}, max(opened_at) from moved group by user_id
      on conflict (user_id, media_ref) do update set opened_at = excluded.opened_at
      where excluded.opened_at > history_items.opened_at
    `);
    await transaction.execute(sql`
      with moved as (
        delete from ${favorites} where ${inArray(favorites.mediaRef, sources)} ${owner} returning *
      )
      insert into ${favorites} (user_id, media_ref, added_at)
      select user_id, ${canonicalMediaRef}, max(added_at) from moved group by user_id
      on conflict (user_id, media_ref) do update set added_at = excluded.added_at
      where excluded.added_at > favorites.added_at
    `);
    await transaction.execute(sql`
      with moved as (
        delete from ${continueWatchingItems} where ${inArray(continueWatchingItems.mediaRef, sources)} ${owner} returning *
      )
      insert into ${continueWatchingItems} (user_id, media_ref, source_ref, season_number,
        episode_number, absolute_episode_number, position_seconds, duration_seconds, updated_at)
      select distinct on (user_id) user_id, ${canonicalMediaRef}, source_ref, season_number,
        episode_number, absolute_episode_number, position_seconds, duration_seconds, updated_at
      from moved order by user_id, updated_at desc, media_ref
      on conflict (user_id, media_ref) do update set
        source_ref = excluded.source_ref, season_number = excluded.season_number,
        episode_number = excluded.episode_number, absolute_episode_number = excluded.absolute_episode_number,
        position_seconds = excluded.position_seconds, duration_seconds = excluded.duration_seconds,
        updated_at = excluded.updated_at
      where excluded.updated_at > continue_watching_items.updated_at
    `);
    await transaction.execute(sql`
      with moved as (
        delete from ${ratings} where ${inArray(ratings.mediaRef, sources)} ${owner} returning *
      )
      insert into ${ratings} (user_id, media_ref, value, created_at, updated_at)
      select distinct on (user_id) user_id, ${canonicalMediaRef}, value, created_at, updated_at
      from moved order by user_id, updated_at desc, media_ref
      on conflict (user_id, media_ref) do update set
        value = excluded.value, created_at = excluded.created_at, updated_at = excluded.updated_at
      where excluded.updated_at > ratings.updated_at
    `);

    // Keep the target delivery (including its ID and inbox state), otherwise the oldest.
    await transaction.execute(sql`
      with ranked as (
        select id, row_number() over (
          partition by user_id, event_key
          order by media_ref <> ${canonicalMediaRef}, created_at, id
        ) as position
        from ${releaseNotifications}
        where ${inArray(releaseNotifications.mediaRef, mediaRefs)} ${owner}
      )
      delete from ${releaseNotifications} where id in (select id from ranked where position > 1)
    `);
    await transaction.execute(sql`
      update ${releaseNotifications} set media_ref = ${canonicalMediaRef}
      where ${inArray(releaseNotifications.mediaRef, sources)} ${owner}
    `);

    // Retire competing active reviews before moving them under the partial unique index.
    await transaction.execute(sql`
      with ranked as (
        select review_id, row_number() over (
          partition by user_id order by updated_at desc, review_id desc
        ) as position
        from ${reviews}
        where ${inArray(reviews.mediaRef, mediaRefs)} ${owner}
          and user_id is not null and deleted_at is null
      )
      update ${reviews} set deleted_at = clock_timestamp()
      where review_id in (select review_id from ranked where position > 1)
    `);
    await transaction.execute(sql`
      update ${reviews} set media_ref = ${canonicalMediaRef}
      where ${inArray(reviews.mediaRef, sources)} ${owner}
    `);
  }
}
