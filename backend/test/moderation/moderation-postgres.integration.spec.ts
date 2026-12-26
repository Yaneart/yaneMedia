import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { AuthRepository } from '../../src/auth/auth.repository';
import { sessions } from '../../src/auth/entities/session.entity';
import { generateToken, hashToken } from '../../src/auth/token';
import { reviewComments } from '../../src/comments/entities/review-comment.entity';
import { ReviewCommentsRepository } from '../../src/comments/review-comments.repository';
import type { DatabaseService } from '../../src/database/database.service';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { contentReports, moderationEvents } from '../../src/moderation/entities/moderation.entity';
import { ModerationRepository } from '../../src/moderation/moderation.repository';
import { ModerationWorkspaceRepository } from '../../src/moderation/moderation-workspace.repository';
import { ProfileChangeRequestsRepository } from '../../src/moderation/profile-change-requests.repository';
import { MediaCommentsRepository } from '../../src/media-comments/media-comments.repository';
import { ProfileRepository } from '../../src/profile/profile.repository';
import { profileAssets } from '../../src/profile/profile-asset.entity';
import { reviews } from '../../src/reviews/entities/review.entity';
import { ReviewsRepository } from '../../src/reviews/reviews.repository';
import { users } from '../../src/users/entities/user.entity';

const describePostgres = process.env.MODERATION_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('reports and moderation with PostgreSQL', () => {
  let client: Client;
  const userIds: string[] = [];
  const mediaRef = `work_${randomUUID()}`;
  let reviewId: string;
  let commentId: string;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const db = drizzle(client);
    for (const [displayName, role] of [
      ['Content author', 'user'],
      ['Reporter', 'user'],
      ['Administrator', 'admin'],
    ] as const) {
      const [user] = await db
        .insert(users)
        .values({
          handle: `moderation_${randomUUID().slice(0, 8)}`,
          displayName,
          role,
          email: `moderation-${randomUUID()}@example.com`,
          emailVerifiedAt: new Date(),
          passwordHash: 'unused',
        })
        .returning({ id: users.id });
      if (!user) throw new Error('Expected moderation user');
      userIds.push(user.id);
    }
    await db
      .insert(mediaWorks)
      .values({ mediaRef, type: 'movie', slug: `moderation-${randomUUID()}` });
    const [review] = await db
      .insert(reviews)
      .values({
        userId: userIds[0],
        mediaRef,
        title: 'Moderation integration review',
        body: 'This review body is long enough for the database constraint.',
        isSpoiler: false,
      })
      .returning({ reviewId: reviews.reviewId });
    if (!review) throw new Error('Expected moderation review');
    reviewId = review.reviewId;
    const commentCreatedAt = new Date();
    const [comment] = await db
      .insert(reviewComments)
      .values({
        reviewId,
        userId: userIds[0],
        body: 'Moderation integration comment',
        createdAt: commentCreatedAt,
        updatedAt: commentCreatedAt,
      })
      .returning({ commentId: reviewComments.commentId });
    if (!comment) throw new Error('Expected moderation comment');
    commentId = comment.commentId;
  });

  afterAll(async () => {
    if (!client) return;
    try {
      const db = drizzle(client);
      await db
        .delete(moderationEvents)
        .where(inArray(moderationEvents.administratorUserId, userIds));
      await db.delete(contentReports).where(inArray(contentReports.reporterUserId, userIds));
      if (reviewId) await db.delete(reviews).where(eq(reviews.reviewId, reviewId));
      if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
      await db.delete(mediaWorks).where(eq(mediaWorks.mediaRef, mediaRef));
    } finally {
      await client.end();
    }
  });

  it('creates one open report per reporter and rejects own or unavailable targets', async () => {
    const repository = new ModerationRepository({
      db: drizzle(client),
    } as unknown as DatabaseService);
    await expect(
      repository.createReport({
        reporterUserId: userIds[0],
        targetType: 'review',
        targetId: reviewId,
        reason: 'spam',
      }),
    ).resolves.toEqual({ state: 'own' });

    const created = await repository.createReport({
      reporterUserId: userIds[1],
      targetType: 'review',
      targetId: reviewId,
      reason: 'abuse',
      note: 'Проверить содержание',
    });
    expect(created).toMatchObject({
      state: 'created',
      report: { reporterUserId: userIds[1], targetId: reviewId, status: 'open' },
    });
    await expect(
      repository.createReport({
        reporterUserId: userIds[1],
        targetType: 'review',
        targetId: reviewId,
        reason: 'spam',
      }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(
      repository.createReport({
        reporterUserId: userIds[1],
        targetType: 'comment',
        targetId: 'comment_00000000-0000-4000-8000-000000000099',
        reason: 'spam',
      }),
    ).resolves.toEqual({ state: 'missing' });
  });

  it('atomically hides, restores, decides, and audits without leaking hidden content publicly', async () => {
    const db = drizzle(client);
    const repository = new ModerationRepository({ db } as unknown as DatabaseService);
    const reviewsRepository = new ReviewsRepository({ db } as unknown as DatabaseService);
    const commentsRepository = new ReviewCommentsRepository({ db } as unknown as DatabaseService);
    const [report] = await db
      .select()
      .from(contentReports)
      .where(
        and(eq(contentReports.reporterUserId, userIds[1]), eq(contentReports.targetId, reviewId)),
      )
      .limit(1);
    if (!report) throw new Error('Expected open report');

    await expect(
      repository.setReviewVisibility(
        reviewId,
        userIds[2],
        'moderation_hidden',
        'Скрыто после проверки',
      ),
    ).resolves.toBe(true);
    await expect(reviewsRepository.findPublicById(reviewId)).resolves.toBeUndefined();
    await expect(commentsRepository.publicReviewExists(reviewId)).resolves.toBe(false);
    await repository.setReviewVisibility(reviewId, userIds[2], 'published', 'Нарушение устранено');
    await expect(reviewsRepository.findPublicById(reviewId)).resolves.toBeDefined();

    await repository.setCommentVisibility(
      commentId,
      userIds[2],
      'moderation_hidden',
      'Комментарий скрыт',
    );
    await expect(reviewsRepository.countPublicComments(reviewId)).resolves.toBe(0);
    await repository.setCommentVisibility(
      commentId,
      userIds[2],
      'published',
      'Комментарий восстановлен',
    );
    await expect(reviewsRepository.countPublicComments(reviewId)).resolves.toBe(1);
    const ceiling = await commentsRepository.findLatestPublicBoundary(reviewId);
    expect(ceiling).toBeDefined();
    if (!ceiling) throw new Error('Expected restored comment boundary');
    await expect(commentsRepository.findPublicPage(reviewId, null, ceiling, 20)).resolves.toEqual([
      expect.objectContaining({ commentId, body: 'Moderation integration comment' }),
    ]);

    await expect(
      repository.decideReport(report.reportId, userIds[2], 'resolved', 'Жалоба подтверждена'),
    ).resolves.toBe(true);
    await expect(
      repository.decideReport(report.reportId, userIds[2], 'rejected', 'Повтор'),
    ).resolves.toBe(false);
    const [decided] = await db
      .select()
      .from(contentReports)
      .where(eq(contentReports.reportId, report.reportId));
    expect(decided).toMatchObject({
      status: 'resolved',
      decision: 'Жалоба подтверждена',
      decidedByUserId: userIds[2],
    });
    expect(
      await db
        .select()
        .from(moderationEvents)
        .where(eq(moderationEvents.administratorUserId, userIds[2])),
    ).toHaveLength(5);
  });

  it('groups live complaints, keeps a snapshot and restores the hidden publication', async () => {
    const database = { db: drizzle(client) } as unknown as DatabaseService;
    const reports = new ModerationRepository(database);
    const workspace = new ModerationWorkspaceRepository(database);
    const comments = new ReviewCommentsRepository(database);
    const [comment] = await database.db
      .select()
      .from(reviewComments)
      .where(eq(reviewComments.commentId, commentId));
    const submissions = await Promise.all(
      [userIds[1], userIds[2]].map((reporterUserId) =>
        reports.createReport({
          reporterUserId,
          targetType: 'comment',
          targetId: commentId,
          reason: 'spam',
        }),
      ),
    );
    const [submission] = submissions;
    if (submission.state !== 'created') throw new Error('Expected open complaint');
    await comments.update(commentId, userIds[0], comment.updatedAt, {
      body: 'Edited after reports',
    });
    const queue = await reports.findReports('open', undefined, 20);
    expect(queue.filter(({ targetId }) => targetId === commentId)).toHaveLength(2);
    expect(queue[0]).toMatchObject({
      targetId: commentId,
      preview: { body: 'Edited after reports', reviewId, mediaRef },
      snapshot: { body: 'Moderation integration comment' },
    });
    expect(
      await reports.hideAndResolve(submission.report.reportId, userIds[2], 'Причина для автора'),
    ).toBe(true);
    expect(await reports.findReports('open', undefined, 20)).toEqual([]);
    expect(await workspace.listHidden(0)).toEqual([expect.objectContaining({ id: commentId })]);
    expect((await workspace.getInbox(userIds[0])).events[0]).toMatchObject({
      action: 'comment_hide',
      decision: 'Причина для автора',
      entityId: commentId,
    });
    expect((await workspace.getInbox(userIds[1])).reports[0]).toMatchObject({ status: 'resolved' });
    expect((await workspace.getInbox(userIds[1])).reports[0]).not.toHaveProperty('decision');
    await reports.setCommentVisibility(commentId, userIds[2], 'published', 'Восстановлено');
    await expect(
      reports.hideAndResolve(submission.report.reportId, userIds[2], 'Повтор'),
    ).rejects.toMatchObject({ status: 409 });
    expect(await workspace.listHidden(0)).toEqual([]);
  });

  it('revokes sessions on ban and requires fresh sign-in after unban', async () => {
    const database = { db: drizzle(client) } as unknown as DatabaseService;
    const workspace = new ModerationWorkspaceRepository(database);
    const auth = new AuthRepository(database);
    const userId = userIds[1];
    const adminId = userIds[2];
    const session = () => ({
      tokenHash: hashToken(generateToken()),
      userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const oldSessions = [await auth.create(session()), await auth.create(session())];

    const ban = { banned: true, decision: 'Нарушение правил' };
    await expect(workspace.setAccountBan(adminId, adminId, ban)).rejects.toMatchObject({
      status: 409,
    });
    await workspace.setAccountBan(userId, adminId, ban);
    await workspace.setAccountBan(userId, adminId, ban);
    expect((await workspace.getUser(userId)).bannedAt).toBeInstanceOf(Date);
    expect(
      await database.db.select().from(sessions).where(eq(sessions.userId, userId)),
    ).toHaveLength(0);
    await expect(auth.create(session())).rejects.toMatchObject({
      response: { code: 'ACCOUNT_BANNED' },
    });

    await workspace.setAccountBan(userId, adminId, { banned: false, decision: 'Бан снят' });
    expect(await workspace.getUser(userId)).toMatchObject({ bannedAt: null });
    const fresh = await auth.create(session());
    await expect(auth.findUserBySessionHash(fresh.tokenHash)).resolves.toMatchObject({
      id: userId,
    });
    for (const { tokenHash } of oldSessions) {
      await expect(auth.findUserBySessionHash(tokenHash)).resolves.toBeUndefined();
    }
    const events = await workspace.listEvents(0, userId);
    expect(events.map(({ action }) => action).sort()).toEqual(['account_ban', 'account_unban']);
  });

  it('allows a fresh sign-in after a timed ban expires without reviving the old session', async () => {
    const database = { db: drizzle(client) } as unknown as DatabaseService;
    const workspace = new ModerationWorkspaceRepository(database);
    const auth = new AuthRepository(database);
    const userId = userIds[1];
    const session = () => ({
      tokenHash: hashToken(generateToken()),
      userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const old = await auth.create(session());
    await workspace.setAccountBan(userId, userIds[2], { banned: true, days: 3, decision: 'Пауза' });
    const banned = await workspace.getUser(userId);
    expect(banned.bannedUntil!.getTime() - banned.bannedAt!.getTime()).toBe(3 * 86_400_000);
    await expect(auth.create(session())).rejects.toMatchObject({
      response: { code: 'ACCOUNT_BANNED' },
    });
    await database.db
      .update(users)
      .set({ bannedUntil: new Date(Date.now() - 1) })
      .where(eq(users.id, userId));
    const fresh = await auth.create(session());
    await expect(auth.findUserBySessionHash(fresh.tokenHash)).resolves.toMatchObject({
      id: userId,
    });
    await expect(auth.findUserBySessionHash(old.tokenHash)).resolves.toBeUndefined();
  });

  it('checks command shape before user lookup but validates edit values after it', async () => {
    const requests = new ProfileChangeRequestsRepository({
      db: drizzle(client),
    } as unknown as DatabaseService);
    const admin = userIds[2];
    const base = { field: 'handle', decision: 'Проверка' } as const;
    for (const input of [
      { action: 'edit' },
      { action: 'grant' },
      { action: 'reject' },
      { action: 'unlimited', attempts: 1 },
      { action: 'grant', attempts: 1, value: 'extra' },
    ] as const) {
      await expect(requests.decide(admin, admin, { ...base, ...input })).rejects.toMatchObject({
        status: 400,
        message: 'Параметры не подходят для выбранного действия.',
      });
    }
    await expect(
      requests.decide(admin, admin, { ...base, action: 'edit', value: '!' }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('processes profile requests with independent grants, manual edits and account-wide unlimited changes', async () => {
    const database = { db: drizzle(client) } as unknown as DatabaseService;
    const requests = new ProfileChangeRequestsRepository(database);
    const profiles = new ProfileRepository(database);
    const workspace = new ModerationWorkspaceRepository(database);
    const userId = userIds[1];
    const adminId = userIds[2];
    const name = {
      field: 'displayName',
      value: 'Проверка имени',
      reason: 'Прошу изменить имя',
    } as const;
    const handle = {
      field: 'handle',
      value: `edited_${randomUUID().slice(0, 8)}`,
      reason: 'Прошу изменить ID',
    } as const;
    await expect(requests.create(userId, name)).rejects.toMatchObject({ status: 409 });
    await database.db
      .update(users)
      .set({ displayNameChanges: 2, handleChanges: 2 })
      .where(eq(users.id, userId));
    await requests.create(userId, name);
    await requests.create(userId, handle);
    await expect(requests.create(userId, name)).rejects.toMatchObject({ status: 409 });
    const own = await requests.listForUser(userId);
    const nameRequest = own.find((item) => item.field === 'displayName')!;
    const handleRequest = own.find((item) => item.field === 'handle')!;
    expect(await requests.listOpen(0, 20)).toHaveLength(2);
    expect(await requests.listForUser(adminId)).toEqual([]);

    const grant = {
      field: 'displayName',
      action: 'grant',
      attempts: 2,
      requestId: nameRequest.id,
      decision: 'Две смены',
    } as const;
    const second = new Client({ connectionString: process.env.DATABASE_URL });
    await second.connect();
    try {
      const other = new ProfileChangeRequestsRepository({
        db: drizzle(second),
      } as unknown as DatabaseService);
      const results = await Promise.allSettled([
        requests.decide(userId, adminId, grant),
        other.decide(userId, adminId, grant),
      ]);
      expect(results).toContainEqual({ status: 'fulfilled', value: undefined });
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { status: 409 },
      });
    } finally {
      await second.end();
    }
    const events = await database.db
      .select()
      .from(moderationEvents)
      .where(eq(moderationEvents.entityId, nameRequest.id));
    expect(events).toHaveLength(1);
    await expect(
      requests.decide(userId, adminId, {
        ...grant,
        action: 'edit',
        attempts: undefined,
        value: '',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await workspace.getUser(userId)).remainingChanges).toEqual({
      displayName: 2,
      handle: 0,
    });

    const edit = {
      field: 'handle',
      action: 'edit',
      requestId: handleRequest.id,
      decision: 'Одобрено',
    } as const;
    const occupied = (await workspace.getUser(adminId)).handle;
    await expect(
      requests.decide(userId, adminId, { ...edit, value: occupied }),
    ).rejects.toMatchObject({
      response: { code: 'HANDLE_TAKEN' },
    });
    expect((await requests.listOpen(0, 20)).map(({ id }) => id)).toEqual([handleRequest.id]);
    await requests.decide(userId, adminId, { ...edit, value: handle.value });
    expect(await workspace.getUser(userId)).toMatchObject({
      handle: handle.value,
      remainingChanges: { displayName: 2, handle: 0 },
      profileChangeRequests: [],
    });
    await requests.create(userId, { ...handle, value: `${handle.value}_new` });
    const [pending] = await requests.listOpen(0, 20);
    await requests.decide(userId, adminId, {
      field: 'handle',
      action: 'unlimited',
      requestId: pending.id,
      decision: 'Без лимита',
    });
    expect((await workspace.getUser(userId)).remainingChanges).toEqual({
      displayName: null,
      handle: null,
    });
    expect((await workspace.getUser(adminId)).remainingChanges).toEqual({
      displayName: null,
      handle: null,
    });
    for (const [id, prefix] of [
      [adminId, 'admin'],
      [userId, 'user'],
    ]) {
      for (const i of [1, 2, 3]) {
        await profiles.update(id, {
          displayName: `${prefix} unlimited ${i}`,
          handle: `${prefix}_${handle.value}_${i}`,
        });
      }
    }
    expect(await requests.listOpen(0, 20)).toEqual([]);
  });

  it('restricts writes across publication types and moderates a profile without exposing private data', async () => {
    const database = { db: drizzle(client) } as unknown as DatabaseService;
    const workspace = new ModerationWorkspaceRepository(database);
    const reports = new ModerationRepository(database);
    const reviewsRepository = new ReviewsRepository(database);
    const comments = new ReviewCommentsRepository(database);
    const mediaComments = new MediaCommentsRepository(database);
    const profiles = new ProfileRepository(database);
    const userId = userIds[0];
    const adminId = userIds[2];
    const assetId = randomUUID();
    const objectKey = `avatar_${assetId}.webp`;
    await database.db.insert(profileAssets).values({
      id: assetId,
      objectKey,
      mimeType: 'image/webp',
      width: 512,
      height: 512,
      byteSize: 1,
      checksum: 'a'.repeat(64),
    });
    try {
      const [user] = await database.db
        .update(users)
        .set({ bio: 'Original bio', avatarAssetId: assetId })
        .where(eq(users.id, userId))
        .returning();
      expect(await profiles.searchPublicProfiles(`@${user.handle.slice(0, -2)}`)).toEqual([
        {
          handle: user.handle,
          displayName: user.displayName,
          avatarAssetId: assetId,
          role: user.role,
        },
      ]);
      const receipt = await reports.createReport({
        reporterUserId: userIds[1],
        targetType: 'profile',
        targetId: user.handle,
        profileField: 'avatar',
        reason: 'abuse',
      });
      expect(receipt).toMatchObject({
        state: 'created',
        report: {
          targetId: userId,
          profileField: 'avatar',
          snapshot: { body: 'Original bio', handle: user.handle },
        },
      });
      await workspace.removeProfileField(userId, adminId, {
        field: 'avatar',
        decision: 'Аватар нарушает правила',
      });
      await workspace.removeProfileField(userId, adminId, {
        field: 'bio',
        decision: 'Описание нарушает правила',
      });
      await workspace.removeProfileField(userId, adminId, {
        field: 'handle',
        decision: 'Ник нарушает правила',
      });
      await expect(profiles.findAssetByObjectKey(objectKey)).resolves.toBeUndefined();
      expect(await workspace.getUser(userId)).toMatchObject({ bio: '', avatarUrl: null });
      expect((await workspace.getUser(userId)).handle).not.toBe(user.handle);
      expect(await workspace.getUser(userId)).not.toHaveProperty('email');

      await workspace.setPostingRestriction(userId, adminId, {
        days: 7,
        decision: 'Пауза в публикациях',
      });
      const [review] = await database.db
        .select()
        .from(reviews)
        .where(eq(reviews.reviewId, reviewId));
      for (const write of [
        () => comments.create(reviewId, userId, 'Restricted comment'),
        () => mediaComments.create(mediaRef, userId, 'Restricted comment'),
        () => reviewsRepository.update(reviewId, userId, review.updatedAt, { title: 'Blocked' }),
      ]) {
        await expect(write()).rejects.toMatchObject({ response: { code: 'POSTING_RESTRICTED' } });
      }
      expect(await workspace.listEvents(0, userId)).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'posting_restrict' })]),
      );
      await workspace.setPostingRestriction(userId, adminId, {
        days: 0,
        decision: 'Ограничение снято',
      });
      expect(
        await reviewsRepository.update(reviewId, userId, review.updatedAt, { title: 'Allowed' }),
      ).toBeDefined();
    } finally {
      await database.db.update(users).set({ avatarAssetId: null }).where(eq(users.id, userId));
      await database.db.delete(profileAssets).where(eq(profileAssets.id, assetId));
    }
  });
});
