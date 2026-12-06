import { sql, type SQL } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import type { ModerationPreview } from './entities/moderation.entity';

export type ModerationDatabase = DatabaseService['db'];
export type ModerationTransaction = Parameters<Parameters<ModerationDatabase['transaction']>[0]>[0];
export type TargetPreview = ModerationPreview & {
  id: string;
  kind: 'review' | 'comment' | 'profile';
};

const publications = sql`
  select review_id as id, 'review' as kind, user_id, title, body, media_ref,
    review_id, publication_state::text as state, deleted_at
  from reviews
  union all
  select c.comment_id, 'comment', c.user_id, r.title, c.body, r.media_ref,
    r.review_id, c.publication_state::text, c.deleted_at
  from review_comments c join reviews r on r.review_id = c.review_id
  union all
  select comment_id, 'comment', user_id, null, body, media_ref,
    null, publication_state::text, deleted_at
  from media_comments`;

export async function readTargets(
  db: ModerationDatabase | ModerationTransaction,
  filter: SQL,
  tail = sql``,
) {
  const result = await db.execute<TargetPreview>(sql`
    select t.id, t.kind, t.user_id as "authorUserId", u.handle, t.title, t.body,
      t.media_ref as "mediaRef", t.review_id as "reviewId",
      case when t.kind = 'profile' and u.avatar_asset_id is not null
        then '/api/v1/profile-assets/avatar_' || u.avatar_asset_id || '.webp' end as "avatarUrl",
      case when t.deleted_at is not null then 'deleted' else t.state end as visibility
    from (
      ${publications}
      union all
      select id::text, 'profile', id, display_name, bio, null, null, 'published', null
      from users
    ) t left join users u on u.id = t.user_id
    where ${filter}
    ${tail}
  `);
  return result.rows;
}

export async function readTarget(db: ModerationDatabase | ModerationTransaction, id: string) {
  const [target] = await readTargets(db, sql`t.id = ${id}`);
  return target;
}

export function publicationTable(id: string) {
  if (id.startsWith('review_'))
    return { table: sql`reviews`, key: sql`review_id`, kind: 'review' } as const;
  if (id.startsWith('media_comment_'))
    return { table: sql`media_comments`, key: sql`comment_id`, kind: 'comment' } as const;
  return { table: sql`review_comments`, key: sql`comment_id`, kind: 'comment' } as const;
}
