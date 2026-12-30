import { sql } from 'drizzle-orm';
import type { mediaComments } from '../media-comments/entities/media-comment.entity';
import type { reviewComments } from './entities/review-comment.entity';

// A v1 cursor holds milliseconds. Recover the immutable instant by ID, including
// for a soft-deleted or hidden comment, without changing the signed payload.
export function commentBoundary(
  table: typeof reviewComments | typeof mediaComments,
  boundary: { commentId: string; createdAt: Date },
) {
  const { commentId, createdAt } = boundary;
  const timestamp = sql`${createdAt.toISOString()}::timestamptz`;
  return sql`(coalesce((
    select created_at from ${table}
    where comment_id = ${commentId} and date_trunc('milliseconds', created_at) = ${timestamp}
  ), ${timestamp}), ${commentId})`;
}
