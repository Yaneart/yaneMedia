import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { alias } from 'drizzle-orm/pg-core';
import { revokeUserSessions } from '../auth/auth.repository';
import { DatabaseService } from '../database/database.service';
import { createModerationHandle } from '../users/handle';
import { users } from '../users/entities/user.entity';
import { remainingIdentityChanges } from '../users/profile-identity';
import { profileSearch } from '../users/profile-search';
import { isSponsor } from '../users/sponsorship';
import type {
  AccountBanDto,
  ProfileFieldModerationDto,
  PostingRestrictionDto,
  SponsorshipDto,
} from './dto/moderation.dto';
import { contentReports, moderationEvents } from './entities/moderation.entity';
import { profileChangeRequests } from './entities/profile-change-request.entity';
import { readTargets, type ModerationTransaction } from './moderation-targets';

export const MODERATION_PAGE_SIZE = 20;
const admin = alias(users, 'administrator');
const subject = alias(users, 'subject');
const userSummary = {
  id: users.id,
  handle: users.handle,
  displayName: users.displayName,
  bio: users.bio,
  avatarUrl: sql<string | null>`case when ${users.avatarAssetId} is not null
    then '/api/v1/profile-assets/avatar_' || ${users.avatarAssetId} || '.webp' end`,
  role: users.role,
  postingRestrictedUntil: users.postingRestrictedUntil,
  bannedAt: users.bannedAt,
  bannedUntil: users.bannedUntil,
};
const publicActions = [
  'review_hide',
  'review_restore',
  'comment_hide',
  'comment_restore',
  'posting_restrict',
  'posting_restore',
  'profile_field_remove',
  'account_ban',
  'account_unban',
  'profile_identity_edit',
  'profile_identity_grant',
  'profile_identity_unlimited',
  'profile_change_request_reject',
] as const;

@Injectable()
export class ModerationWorkspaceRepository {
  constructor(private readonly database: DatabaseService) {}

  listHidden(offset: number) {
    return readTargets(
      this.database.db,
      sql`t.state = 'moderation_hidden' and t.deleted_at is null`,
      sql`order by t.id limit ${MODERATION_PAGE_SIZE + 1} offset ${offset}`,
    );
  }

  listEvents(offset: number, userId?: string) {
    return this.database.db
      .select({
        id: moderationEvents.id,
        action: moderationEvents.action,
        entityId: moderationEvents.entityId,
        decision: moderationEvents.decision,
        detail: moderationEvents.detail,
        createdAt: moderationEvents.createdAt,
        administrator: admin.handle,
        subject: subject.handle,
      })
      .from(moderationEvents)
      .leftJoin(admin, eq(admin.id, moderationEvents.administratorUserId))
      .leftJoin(subject, eq(subject.id, moderationEvents.subjectUserId))
      .where(
        userId
          ? sql`(
        ${moderationEvents.subjectUserId} = ${userId}
        or (${moderationEvents.subjectUserId} is null and (
          exists (select 1 from reviews where review_id = ${moderationEvents.entityId} and user_id = ${userId})
          or exists (select 1 from review_comments where comment_id = ${moderationEvents.entityId} and user_id = ${userId})
          or exists (select 1 from media_comments where comment_id = ${moderationEvents.entityId} and user_id = ${userId})
        ))
      )`
          : undefined,
      )
      .orderBy(desc(moderationEvents.createdAt), desc(moderationEvents.id))
      .limit(MODERATION_PAGE_SIZE + 1)
      .offset(offset);
  }

  searchUsers(query: string) {
    const search = profileSearch(query);
    if (!search) return [];
    return this.database.db
      .select(userSummary)
      .from(users)
      .where(search.where)
      .orderBy(...search.orderBy)
      .limit(MODERATION_PAGE_SIZE);
  }

  async getUser(userId: string) {
    const [user] = await this.database.db
      .select({
        ...userSummary,
        sponsorSince: users.sponsorSince,
        sponsorUntil: users.sponsorUntil,
        identity: {
          profileChangesUnlimited: users.profileChangesUnlimited,
          displayNameChanges: users.displayNameChanges,
          handleChanges: users.handleChanges,
          displayNameChangeLimit: users.displayNameChangeLimit,
          handleChangeLimit: users.handleChangeLimit,
        },
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundException('Пользователь не найден');
    const requests = await this.database.db
      .select()
      .from(profileChangeRequests)
      .where(
        and(eq(profileChangeRequests.userId, userId), eq(profileChangeRequests.status, 'open')),
      )
      .orderBy(desc(profileChangeRequests.createdAt), desc(profileChangeRequests.id));
    const { identity, sponsorSince, sponsorUntil, ...summary } = user;
    return {
      ...summary,
      sponsorship: isSponsor({ sponsorSince, sponsorUntil }) ? { until: sponsorUntil } : null,
      remainingChanges: remainingIdentityChanges({ ...identity, role: user.role }),
      profileChangeRequests: requests,
    };
  }

  setSponsorship(userId: string, administratorUserId: string, input: SponsorshipDto) {
    return this.database.db.transaction(async (tx) => {
      const [user] = await tx
        .select({
          sponsorSince: users.sponsorSince,
          sponsorUntil: users.sponsorUntil,
        })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!user) throw new NotFoundException('Пользователь не найден');

      const now = new Date();
      const active = isSponsor(user, now);
      const remove = input.term === 'remove';
      if (
        (remove && !user.sponsorSince) ||
        (input.term === 'permanent' && active && !user.sponsorUntil)
      )
        return;
      if (typeof input.term === 'number' && active && !user.sponsorUntil)
        throw new ConflictException('У пользователя уже действует бессрочный статус.');
      const start = active && user.sponsorUntil ? user.sponsorUntil : now;
      const until =
        typeof input.term === 'number' ? new Date(start.getTime() + input.term * 86_400_000) : null;

      await tx
        .update(users)
        .set({
          sponsorSince: remove ? null : active ? user.sponsorSince : now,
          sponsorUntil: until,
          ...(remove ? { avatarFrame: null } : {}),
        })
        .where(eq(users.id, userId));
      await tx.insert(moderationEvents).values({
        administratorUserId,
        subjectUserId: userId,
        entityId: userId,
        decision: input.decision,
        action: remove ? 'sponsor_remove' : 'sponsor_grant',
        detail: until?.toISOString(),
      });
    });
  }

  setPostingRestriction(userId: string, administratorUserId: string, input: PostingRestrictionDto) {
    return this.database.db.transaction(async (tx) => {
      const user = await lockModeratedUser(tx, userId);
      const now = new Date();
      if (!input.days && (!user.postingRestrictedUntil || user.postingRestrictedUntil <= now))
        return;
      const until = input.days ? new Date(now.getTime() + input.days * 86_400_000) : null;
      await tx.update(users).set({ postingRestrictedUntil: until }).where(eq(users.id, userId));
      await tx.insert(moderationEvents).values({
        administratorUserId,
        subjectUserId: userId,
        entityId: userId,
        decision: input.decision,
        action: until ? 'posting_restrict' : 'posting_restore',
        detail: until?.toISOString(),
      });
    });
  }

  setAccountBan(userId: string, administratorUserId: string, input: AccountBanDto) {
    return this.database.db.transaction(async (tx) => {
      const user = await lockModeratedUser(tx, userId);
      const now = new Date();
      const active = user.bannedAt && (!user.bannedUntil || user.bannedUntil > now);
      if (
        (!active && !input.banned) ||
        (active && !user.bannedUntil && input.banned && !input.days)
      )
        return;
      const until =
        input.banned && input.days ? new Date(now.getTime() + input.days * 86_400_000) : null;
      await tx
        .update(users)
        .set({ bannedAt: input.banned ? now : null, bannedUntil: until })
        .where(eq(users.id, userId));
      if (input.banned) await revokeUserSessions(tx, userId, now);
      await tx.insert(moderationEvents).values({
        administratorUserId,
        subjectUserId: userId,
        entityId: userId,
        decision: input.decision,
        action: input.banned ? 'account_ban' : 'account_unban',
        detail: until?.toISOString(),
      });
    });
  }

  removeProfileField(
    userId: string,
    administratorUserId: string,
    input: ProfileFieldModerationDto,
  ) {
    return this.database.db.transaction(async (tx) => {
      const user = await lockModeratedUser(tx, userId);
      const replacement = {
        avatar: { avatarAssetId: null },
        bio: { bio: '' },
        handle: { handle: createModerationHandle(randomUUID()) },
        displayName: { displayName: 'Пользователь' },
      }[input.field];
      if (
        (input.field === 'avatar' && !user.avatarAssetId) ||
        (input.field === 'bio' && !user.bio) ||
        (input.field === 'displayName' && user.displayName === 'Пользователь')
      )
        return;
      await tx
        .update(users)
        .set({ ...replacement, updatedAt: new Date() })
        .where(eq(users.id, userId));
      await tx.insert(moderationEvents).values({
        administratorUserId,
        subjectUserId: userId,
        entityId: userId,
        decision: input.decision,
        action: 'profile_field_remove',
        detail: input.field,
      });
    });
  }

  async getInbox(userId: string) {
    const [events, reports] = await Promise.all([
      this.database.db
        .select({
          id: moderationEvents.id,
          action: moderationEvents.action,
          entityId: moderationEvents.entityId,
          decision: moderationEvents.decision,
          detail: moderationEvents.detail,
          createdAt: moderationEvents.createdAt,
        })
        .from(moderationEvents)
        .where(
          and(
            eq(moderationEvents.subjectUserId, userId),
            inArray(moderationEvents.action, publicActions),
          ),
        )
        .orderBy(desc(moderationEvents.createdAt), desc(moderationEvents.id))
        .limit(20),
      this.database.db
        .select({
          reportId: contentReports.reportId,
          type: contentReports.targetType,
          reason: contentReports.reason,
          title: sql<string | null>`${contentReports.snapshot}->>'title'`,
          status: contentReports.status,
          createdAt: contentReports.createdAt,
        })
        .from(contentReports)
        .where(eq(contentReports.reporterUserId, userId))
        .orderBy(desc(contentReports.createdAt), desc(contentReports.reportId))
        .limit(20),
    ]);
    return { events, reports };
  }
}

async function lockModeratedUser(tx: ModerationTransaction, id: string) {
  const [user] = await tx
    .select({
      role: users.role,
      postingRestrictedUntil: users.postingRestrictedUntil,
      bannedAt: users.bannedAt,
      bannedUntil: users.bannedUntil,
      avatarAssetId: users.avatarAssetId,
      bio: users.bio,
      displayName: users.displayName,
    })
    .from(users)
    .where(eq(users.id, id))
    .for('update');
  if (!user) throw new NotFoundException('Пользователь не найден');
  if (user.role === 'admin')
    throw new ConflictException('Это действие недоступно для администраторов.');
  return user;
}
