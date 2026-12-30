import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';
import { alias } from 'drizzle-orm/pg-core';
import { userBlocks } from '../friends/friendship.entity';
import { desc, notExists, and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { requirePostingAllowed } from '../users/posting-restriction';
import { commentBoundary } from '../comments/comment-boundary';
import { DatabaseService } from '../database/database.service';
import { mediaWorks } from '../media/registry/media-registry.schema';
import { users, type User } from '../users/entities/user.entity';
import type { MediaCommentBoundary } from './media-comment-cursor.service';
import { commentReplies, mediaComments, type MediaComment } from './entities/media-comment.entity';

export type MediaCommentAuthor = Pick<
  User,
  'avatarAssetId' | 'displayName' | 'emailVerifiedAt' | 'handle' | 'id' | 'role'
> &
  Partial<Pick<User, 'telegramSubject'>>;

export interface PublicMediaCommentRow extends MediaComment {
  authorHandle: string | null;
  authorDisplayName: string | null;
  authorRole: User['role'] | null;
  authorAvatarAssetId: string | null;
}

@Injectable()
export class MediaCommentsRepository {
  readonly notices = new EventEmitter<{ reply: [recipient: string, commentId: string] }>();
  constructor(private readonly databaseService: DatabaseService) {}

  async mediaExists(mediaRef: string): Promise<boolean> {
    const [media] = await this.databaseService.db
      .select({ mediaRef: mediaWorks.mediaRef })
      .from(mediaWorks)
      .where(and(eq(mediaWorks.mediaRef, mediaRef), isNull(mediaWorks.redirectMediaRef)))
      .limit(1);
    return Boolean(media);
  }

  async findViewer(userId: string): Promise<MediaCommentAuthor | undefined> {
    const [viewer] = await this.databaseService.db
      .select({
        id: users.id,
        handle: users.handle,
        displayName: users.displayName,
        role: users.role,
        avatarAssetId: users.avatarAssetId,
        emailVerifiedAt: users.emailVerifiedAt,
        telegramSubject: users.telegramSubject,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return viewer;
  }

  async create(
    mediaRef: string,
    userId: string,
    body: string,
    requestedParentId?: string,
  ): Promise<MediaComment | undefined> {
    let notify: string | undefined;
    const created = await this.databaseService.db.transaction(async (transaction) => {
      await requirePostingAllowed(transaction, userId);
      const [media] = await transaction
        .select({ mediaRef: mediaWorks.mediaRef })
        .from(mediaWorks)
        .where(and(eq(mediaWorks.mediaRef, mediaRef), isNull(mediaWorks.redirectMediaRef)))
        .limit(1)
        .for('update');
      if (!media) return undefined;

      let parentCommentId: string | null = null;
      let recipientId: string | null = null;
      if (requestedParentId) {
        const [parent] = await transaction
          .select({
            userId: mediaComments.userId,
            commentId: mediaComments.commentId,
            parentCommentId: mediaComments.parentCommentId,
          })
          .from(mediaComments)
          .where(
            and(
              eq(mediaComments.commentId, requestedParentId),
              eq(mediaComments.mediaRef, mediaRef),
              eq(mediaComments.publicationState, 'published'),
              isNull(mediaComments.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!parent) return undefined;
        if (parent.parentCommentId) {
          // A deleted root can still expose replies. A moderated root hides the entire thread.
          const [root] = await transaction
            .select({ id: mediaComments.commentId })
            .from(mediaComments)
            .where(
              and(
                eq(mediaComments.commentId, parent.parentCommentId),
                eq(mediaComments.mediaRef, mediaRef),
                eq(mediaComments.publicationState, 'published'),
              ),
            )
            .for('share');
          if (!root) return undefined;
        }
        recipientId = parent.userId;
        parentCommentId = parent.parentCommentId ?? parent.commentId;
      }

      const now = new Date();
      const [comment] = await transaction
        .insert(mediaComments)
        .values({ mediaRef, parentCommentId, userId, body, createdAt: now, updatedAt: now })
        .returning();
      if (!comment) throw new Error('Media comment was not returned after creation');
      if (requestedParentId && recipientId && recipientId !== userId) {
        const blocked = await transaction
          .select()
          .from(userBlocks)
          .where(blockedPair(userId, recipientId))
          .limit(1);
        if (!blocked.length) {
          await transaction
            .insert(commentReplies)
            .values({ commentId: comment.commentId, targetId: requestedParentId, recipientId });
          notify = recipientId;
        }
      }
      return comment;
    });
    if (created && notify) this.notices.emit('reply', notify, created.commentId);
    return created;
  }

  async replies(userId: string, onlyId?: string) {
    const db = this.databaseService.db;
    const target = alias(mediaComments, 'target');
    const root = alias(mediaComments, 'root');
    const rows = await db
      .select({
        commentId: mediaComments.commentId,
        createdAt: mediaComments.createdAt,
        preview: sql<string>`left(${mediaComments.body}, 160)`,
        slug: mediaWorks.slug,
        handle: users.handle,
        displayName: users.displayName,
        avatarAssetId: users.avatarAssetId,
        total: sql<number>`count(*) over()::int`,
      })
      .from(commentReplies)
      .innerJoin(mediaComments, eq(mediaComments.commentId, commentReplies.commentId))
      .innerJoin(target, eq(target.commentId, commentReplies.targetId))
      .innerJoin(root, eq(root.commentId, mediaComments.parentCommentId))
      .innerJoin(mediaWorks, eq(mediaWorks.mediaRef, mediaComments.mediaRef))
      .innerJoin(users, eq(users.id, mediaComments.userId))
      .where(
        and(
          eq(commentReplies.recipientId, userId),
          onlyId ? eq(mediaComments.commentId, onlyId) : undefined,
          eq(target.userId, userId),
          isNull(mediaWorks.redirectMediaRef),
          ...[mediaComments, target, root].map((c) =>
            and(isNull(c.deletedAt), eq(c.publicationState, 'published')),
          ),
          notExists(db.select().from(userBlocks).where(blockedPair(users.id, userId))),
        ),
      )
      .orderBy(desc(mediaComments.createdAt), desc(mediaComments.commentId))
      .limit(50);
    return {
      count: rows[0]?.total ?? 0,
      items: rows.map(
        ({ avatarAssetId, commentId, createdAt, preview, slug, handle, displayName }) => ({
          commentId,
          createdAt,
          preview,
          slug,
          handle,
          displayName,
          avatarUrl: avatarAssetId ? `/api/v1/profile-assets/avatar_${avatarAssetId}.webp` : null,
        }),
      ),
    };
  }

  async readReplies(userId: string, commentId?: string) {
    await this.databaseService.db
      .delete(commentReplies)
      .where(
        and(
          eq(commentReplies.recipientId, userId),
          commentId ? eq(commentReplies.commentId, commentId) : undefined,
        ),
      );
  }

  async findById(commentId: string): Promise<MediaComment | undefined> {
    const [comment] = await this.databaseService.db
      .select()
      .from(mediaComments)
      .where(eq(mediaComments.commentId, commentId))
      .limit(1);
    return comment;
  }

  async update(
    commentId: string,
    userId: string,
    expectedUpdatedAt: Date,
    body: string,
  ): Promise<MediaComment | undefined> {
    return this.databaseService.db.transaction(async (transaction) => {
      await requirePostingAllowed(transaction, userId);
      const [comment] = await transaction
        .update(mediaComments)
        .set({
          body,
          updatedAt: sql`greatest(
            date_trunc('milliseconds', now()),
            ${mediaComments.updatedAt} + interval '1 millisecond'
          )`,
        })
        .where(
          and(
            eq(mediaComments.commentId, commentId),
            eq(mediaComments.userId, userId),
            isNull(mediaComments.deletedAt),
            sql`date_trunc('milliseconds', ${mediaComments.updatedAt}) = ${expectedUpdatedAt}`,
          ),
        )
        .returning();
      return comment;
    });
  }

  async softDelete(commentId: string, userId: string): Promise<void> {
    await this.databaseService.db
      .update(mediaComments)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(mediaComments.commentId, commentId),
          eq(mediaComments.userId, userId),
          isNull(mediaComments.deletedAt),
        ),
      );
  }

  async findPublicPage(
    mediaRef: string,
    after: MediaCommentBoundary | undefined,
    limit: number,
  ): Promise<PublicMediaCommentRow[]> {
    return this.databaseService.db
      .select({
        commentId: mediaComments.commentId,
        mediaRef: mediaComments.mediaRef,
        parentCommentId: mediaComments.parentCommentId,
        userId: mediaComments.userId,
        body: mediaComments.body,
        publicationState: mediaComments.publicationState,
        deletedAt: mediaComments.deletedAt,
        createdAt: mediaComments.createdAt,
        updatedAt: mediaComments.updatedAt,
        authorHandle: users.handle,
        authorDisplayName: users.displayName,
        authorRole: users.role,
        authorAvatarAssetId: users.avatarAssetId,
      })
      .from(mediaComments)
      .leftJoin(users, eq(users.id, mediaComments.userId))
      .where(
        and(
          eq(mediaComments.mediaRef, mediaRef),
          eq(mediaComments.publicationState, 'published'),
          or(
            isNull(mediaComments.deletedAt),
            and(
              isNull(mediaComments.parentCommentId),
              sql`exists (
                select 1 from media_comments as visible_replies
                where visible_replies.parent_comment_id = ${mediaComments.commentId}
                  and visible_replies.publication_state = 'published'
                  and visible_replies.deleted_at is null
              )`,
            ),
          ),
          or(
            isNull(mediaComments.parentCommentId),
            sql`exists (
              select 1 from media_comments as visible_roots
              where visible_roots.comment_id = ${mediaComments.parentCommentId}
                and visible_roots.publication_state = 'published'
            )`,
          ),
          after
            ? sql`(${mediaComments.createdAt}, ${mediaComments.commentId}) > ${commentBoundary(mediaComments, after)}`
            : undefined,
        ),
      )
      .orderBy(asc(mediaComments.createdAt), asc(mediaComments.commentId))
      .limit(limit);
  }
}

function blockedPair(sender: string | typeof users.id, recipient: string) {
  return or(
    and(eq(userBlocks.blockerId, sender), eq(userBlocks.blockedId, recipient)),
    and(eq(userBlocks.blockerId, recipient), eq(userBlocks.blockedId, sender)),
  );
}
