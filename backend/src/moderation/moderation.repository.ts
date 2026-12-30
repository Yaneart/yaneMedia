import { ConflictException, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { reviewComments } from '../comments/entities/review-comment.entity';
import { mediaComments } from '../media-comments/entities/media-comment.entity';
import { reviews } from '../reviews/entities/review.entity';
import { users } from '../users/entities/user.entity';
import type { AdminReportStatus, ReportReason } from './dto/moderation.dto';
import {
  contentReports,
  moderationEvents,
  type ContentReport,
  type ProfileModerationField,
} from './entities/moderation.entity';
import type { ReportBoundary } from './report-cursor.service';
import {
  publicationTable,
  readTarget,
  readTargets,
  type ModerationTransaction,
  type TargetPreview,
} from './moderation-targets';

export type ReportCreationResult =
  { state: 'created'; report: ContentReport } | { state: 'missing' } | { state: 'own' };

@Injectable()
export class ModerationRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findReporter(userId: string) {
    const [user] = await this.databaseService.db
      .select({
        id: users.id,
        emailVerifiedAt: users.emailVerifiedAt,
        telegramSubject: users.telegramSubject,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return user;
  }

  async createReport(input: {
    reporterUserId: string;
    targetType: 'review' | 'comment' | 'profile';
    targetId: string;
    reason: ReportReason;
    note?: string;
    profileField?: ProfileModerationField;
  }): Promise<ReportCreationResult> {
    return this.databaseService.db.transaction(async (transaction) => {
      let authorUserId: string | null;
      let targetId = input.targetId;

      if (input.targetType === 'profile') {
        const [profile] = await transaction
          .select({ id: users.id })
          .from(users)
          .where(eq(users.handle, input.targetId))
          .for('update');
        if (!profile) return { state: 'missing' };
        targetId = profile.id;
        authorUserId = profile.id;
      } else if (input.targetType === 'review') {
        const [review] = await transaction
          .select({ userId: reviews.userId })
          .from(reviews)
          .where(
            and(
              eq(reviews.reviewId, input.targetId),
              eq(reviews.publicationState, 'published'),
              isNull(reviews.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!review) return { state: 'missing' };
        authorUserId = review.userId;
      } else if (input.targetId.startsWith('media_comment_')) {
        const [comment] = await transaction
          .select({ userId: mediaComments.userId })
          .from(mediaComments)
          .where(
            and(
              eq(mediaComments.commentId, input.targetId),
              eq(mediaComments.publicationState, 'published'),
              isNull(mediaComments.deletedAt),
              or(
                isNull(mediaComments.parentCommentId),
                sql`exists (
                  select 1 from media_comments as report_roots
                  where report_roots.comment_id = ${mediaComments.parentCommentId}
                    and report_roots.publication_state = 'published'
                )`,
              ),
            ),
          )
          .limit(1)
          .for('update');
        if (!comment) return { state: 'missing' };
        authorUserId = comment.userId;
      } else {
        const [candidate] = await transaction
          .select({ reviewId: reviewComments.reviewId })
          .from(reviewComments)
          .where(eq(reviewComments.commentId, input.targetId))
          .limit(1);
        if (!candidate) return { state: 'missing' };

        const [review] = await transaction
          .select({ reviewId: reviews.reviewId })
          .from(reviews)
          .where(
            and(
              eq(reviews.reviewId, candidate.reviewId),
              eq(reviews.publicationState, 'published'),
              isNull(reviews.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!review) return { state: 'missing' };

        const [comment] = await transaction
          .select({ userId: reviewComments.userId })
          .from(reviewComments)
          .where(
            and(
              eq(reviewComments.commentId, input.targetId),
              eq(reviewComments.reviewId, candidate.reviewId),
              eq(reviewComments.publicationState, 'published'),
              isNull(reviewComments.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!comment) return { state: 'missing' };
        authorUserId = comment.userId;
      }

      if (authorUserId === input.reporterUserId) return { state: 'own' };

      const now = new Date();
      const snapshot = await readTarget(transaction, targetId);
      const [report] = await transaction
        .insert(contentReports)
        .values({ ...input, targetId, snapshot, createdAt: now, updatedAt: now })
        .returning();
      if (!report) throw new Error('Report was not returned after creation');
      return { state: 'created', report };
    });
  }

  async findReports(
    status: AdminReportStatus,
    boundary: ReportBoundary | undefined,
    limit: number,
  ): Promise<(ContentReport & { preview?: TargetPreview })[]> {
    const reports = await this.databaseService.db
      .select()
      .from(contentReports)
      .where(
        and(
          status === 'all' ? undefined : eq(contentReports.status, status),
          boundary
            ? sql`(${contentReports.createdAt}, ${contentReports.reportId}) < (
                coalesce((select created_at from content_reports
                  where report_id = ${boundary.reportId}
                  and date_trunc('milliseconds', created_at) = ${boundary.createdAt.toISOString()}::timestamptz
                ), ${boundary.createdAt.toISOString()}::timestamptz), ${boundary.reportId}
              )`
            : undefined,
        ),
      )
      .orderBy(desc(contentReports.createdAt), desc(contentReports.reportId))
      .limit(limit);
    if (!reports.length) return [];
    const ids = [...new Set(reports.map((report) => report.targetId))];
    const previews = await readTargets(
      this.databaseService.db,
      sql`t.id in (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    const byId = new Map(previews.map((preview) => [preview.id, preview]));
    return reports.map((report) => ({ ...report, preview: byId.get(report.targetId) }));
  }

  setReviewVisibility(
    reviewId: string,
    administratorUserId: string,
    state: 'published' | 'moderation_hidden',
    decision: string,
  ): Promise<boolean> {
    return this.databaseService.db.transaction((tx) =>
      this.changeVisibility(tx, reviewId, administratorUserId, state, decision),
    );
  }

  setCommentVisibility(
    commentId: string,
    administratorUserId: string,
    state: 'published' | 'moderation_hidden',
    decision: string,
  ): Promise<boolean> {
    return this.databaseService.db.transaction((tx) =>
      this.changeVisibility(tx, commentId, administratorUserId, state, decision),
    );
  }

  private async changeVisibility(
    tx: ModerationTransaction,
    id: string,
    administratorUserId: string,
    state: 'published' | 'moderation_hidden',
    decision: string,
  ): Promise<boolean> {
    const { table, key, kind } = publicationTable(id);
    const {
      rows: [item],
    } = await tx.execute<{ state: string; userId: string | null }>(sql`
      select publication_state::text as state, user_id as "userId"
      from ${table} where ${key} = ${id} and deleted_at is null for update
    `);
    if (!item) return false;
    if (item.state === state) return true;

    await tx.execute(sql`update ${table} set publication_state = ${state} where ${key} = ${id}`);
    await tx.insert(moderationEvents).values({
      administratorUserId,
      subjectUserId: item.userId,
      action: state === 'published' ? `${kind}_restore` : `${kind}_hide`,
      entityId: id,
      decision,
    });
    return true;
  }

  async hideAndResolve(reportId: string, administratorUserId: string, decision: string) {
    return this.databaseService.db.transaction(async (tx) => {
      const [report] = await tx
        .select()
        .from(contentReports)
        .where(eq(contentReports.reportId, reportId));
      if (!report || report.targetType === 'profile') return false;
      if (
        !(await this.changeVisibility(
          tx,
          report.targetId,
          administratorUserId,
          'moderation_hidden',
          decision,
        ))
      ) {
        throw new ConflictException('Публикация уже удалена. Закройте жалобу без скрытия.');
      }
      const now = new Date();
      const closed = await tx
        .update(contentReports)
        .set({
          status: 'resolved',
          decision,
          decidedByUserId: administratorUserId,
          decidedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(contentReports.targetType, report.targetType),
            eq(contentReports.targetId, report.targetId),
            eq(contentReports.status, 'open'),
          ),
        )
        .returning({ reportId: contentReports.reportId });
      if (!closed.some((item) => item.reportId === reportId)) {
        throw new ConflictException('Эта жалоба уже рассмотрена. Обновите очередь.');
      }
      await tx.insert(moderationEvents).values(
        closed.map((item) => ({
          administratorUserId,
          action: 'report_resolve' as const,
          entityId: item.reportId,
          decision,
          createdAt: now,
        })),
      );
      return true;
    });
  }

  async decideReport(
    reportId: string,
    administratorUserId: string,
    status: 'resolved' | 'rejected',
    decision: string,
  ): Promise<boolean> {
    return this.databaseService.db.transaction(async (transaction) => {
      const [report] = await transaction
        .select({ reportId: contentReports.reportId })
        .from(contentReports)
        .where(and(eq(contentReports.reportId, reportId), eq(contentReports.status, 'open')))
        .limit(1)
        .for('update');
      if (!report) return false;

      const now = new Date();
      await transaction
        .update(contentReports)
        .set({
          status,
          decision,
          decidedByUserId: administratorUserId,
          decidedAt: now,
          updatedAt: now,
        })
        .where(eq(contentReports.reportId, reportId));
      await transaction.insert(moderationEvents).values({
        administratorUserId,
        action: status === 'resolved' ? 'report_resolve' : 'report_reject',
        entityId: reportId,
        decision,
        createdAt: now,
      });
      return true;
    });
  }
}
