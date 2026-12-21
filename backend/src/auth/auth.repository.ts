import { sharedWatching } from '../friends/friendship.entity';
import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { EventEmitter } from 'node:events';
import { NewSession, Session, sessions } from './entities/session.entity';
import { type User, users } from '../users/entities/user.entity';
import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { torrentSessions } from '../torrent/torrent-session.entity';
import { activeTorrentStates } from '../torrent/torrent-session.state';
import {
  emailVerificationTokens,
  NewEmailVerificationToken,
} from './entities/email-verification-token.entity';
import { NewPasswordResetToken, passwordResetTokens } from './entities/password-reset-token.entity';
import { withInitialHandle } from '../users/handle';
import { isUniqueViolation } from '../database/is-unique-violation';

@Injectable()
export class AuthRepository {
  readonly loggedOut = new EventEmitter<{ session: [string] }>();
  constructor(private readonly databaseService: DatabaseService) {}

  async findOrCreateTelegramUser(subject: string, displayName: string): Promise<User> {
    const id = randomUUID();
    const created = await withInitialHandle(id, async (handle) =>
      this.databaseService.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({
            id,
            handle,
            displayName,
            telegramSubject: subject,
            registeredWithTelegram: true,
          })
          .onConflictDoNothing({ target: users.telegramSubject })
          .returning();
        if (created) await tx.insert(sharedWatching).values({ userId: created.id });
        return created;
      }),
    );
    if (created) return created;
    const [existing] = await this.databaseService.db
      .select()
      .from(users)
      .where(eq(users.telegramSubject, subject));
    if (!existing) throw new Error('Telegram account disappeared during sign-in');
    return existing;
  }

  async linkTelegram(userId: string, subject: string): Promise<void> {
    try {
      const [updated] = await this.databaseService.db
        .update(users)
        .set({ telegramSubject: subject, updatedAt: new Date() })
        .where(
          and(
            eq(users.id, userId),
            or(isNull(users.telegramSubject), eq(users.telegramSubject, subject)),
            or(isNull(users.bannedAt), lte(users.bannedUntil, new Date())),
          ),
        )
        .returning({ id: users.id });
      if (updated) return;
    } catch (error) {
      if (!isUniqueViolation(error, 'users_telegram_subject_unique')) throw error;
    }
    throw new ConflictException('Этот Telegram уже привязан или привязка недоступна.');
  }

  async create(data: NewSession): Promise<Session> {
    return this.databaseService.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ bannedAt: users.bannedAt, bannedUntil: users.bannedUntil })
        .from(users)
        .where(eq(users.id, data.userId))
        .for('share');
      if (user?.bannedAt && (!user.bannedUntil || user.bannedUntil > new Date())) {
        throw new ForbiddenException({
          code: 'ACCOUNT_BANNED',
          message: 'Аккаунт заблокирован.',
          details: { bannedUntil: user.bannedUntil?.toISOString() ?? null },
        });
      }
      if (!user) throw new Error('Не удалось создать сессию');

      const [session] = await tx.insert(sessions).values(data).returning();
      if (!session) throw new Error('Не удалось создать сессию');
      return session;
    });
  }

  async findUserBySessionHash(
    tokenHash: string,
    now = new Date(),
    requireVerified = true,
  ): Promise<
    | (Pick<User, 'id' | 'displayName' | 'email' | 'createdAt' | 'role' | 'emailVerifiedAt'> &
        Partial<
          Pick<User, 'sponsorSince' | 'sponsorUntil' | 'telegramSubject' | 'registeredWithTelegram'>
        >)
    | undefined
  > {
    const [user] = await this.databaseService.db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        createdAt: users.createdAt,
        role: users.role,
        sponsorSince: users.sponsorSince,
        sponsorUntil: users.sponsorUntil,
        emailVerifiedAt: users.emailVerifiedAt,
        telegramSubject: users.telegramSubject,
        registeredWithTelegram: users.registeredWithTelegram,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          gt(sessions.expiresAt, now),
          or(isNull(users.bannedAt), lte(users.bannedUntil, now)),
          ...(requireVerified
            ? [or(isNotNull(users.emailVerifiedAt), isNotNull(users.telegramSubject))]
            : []),
        ),
      )
      .limit(1);

    return user;
  }

  async deleteByTokenHash(tokenHash: string): Promise<void> {
    await this.databaseService.db.transaction(async (tx) => {
      const [session] = await tx
        .delete(sessions)
        .where(eq(sessions.tokenHash, tokenHash))
        .returning({ userId: sessions.userId });
      if (!session) return;
      await stopUserTorrentSessions(tx, session.userId, new Date());
    });
    this.loggedOut.emit('session', tokenHash);
  }

  async deleteExpiredByTokenHash(tokenHash: string, now = new Date()): Promise<void> {
    await this.databaseService.db
      .delete(sessions)
      .where(and(eq(sessions.tokenHash, tokenHash), lte(sessions.expiresAt, now)));
  }

  async saveVerificationToken(data: NewEmailVerificationToken): Promise<boolean> {
    const createdAt = new Date();
    const cooldownBefore = new Date(createdAt.getTime() - 60_000);

    const [saved] = await this.databaseService.db
      .insert(emailVerificationTokens)
      .values({ ...data, createdAt })
      .onConflictDoUpdate({
        target: emailVerificationTokens.userId,
        set: {
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          createdAt,
          pendingEmail: data.pendingEmail ?? null,
          pendingPasswordHash: data.pendingPasswordHash ?? null,
        },
        setWhere: lte(emailVerificationTokens.createdAt, cooldownBefore),
      })
      .returning({ userId: emailVerificationTokens.userId });

    return Boolean(saved);
  }

  async deleteVerificationToken(tokenHash: string): Promise<void> {
    await this.databaseService.db
      .delete(emailVerificationTokens)
      .where(eq(emailVerificationTokens.tokenHash, tokenHash));
  }

  async verifyEmailByTokenHash(
    tokenHash: string,
    now = new Date(),
    ownerId?: string,
  ): Promise<boolean> {
    return this.databaseService.db.transaction(async (tx) => {
      const [token] = await tx
        .delete(emailVerificationTokens)
        .where(
          and(
            eq(emailVerificationTokens.tokenHash, tokenHash),
            gt(emailVerificationTokens.expiresAt, now),
            ownerId
              ? and(
                  eq(emailVerificationTokens.userId, ownerId),
                  isNotNull(emailVerificationTokens.pendingEmail),
                )
              : isNull(emailVerificationTokens.pendingEmail),
          ),
        )
        .returning({
          userId: emailVerificationTokens.userId,
          pendingEmail: emailVerificationTokens.pendingEmail,
          pendingPasswordHash: emailVerificationTokens.pendingPasswordHash,
        });

      if (!token) {
        return false;
      }

      const [user] = await tx
        .update(users)
        .set({
          emailVerifiedAt: now,
          updatedAt: now,
          ...(ownerId
            ? { email: token.pendingEmail, passwordHash: token.pendingPasswordHash }
            : {}),
        })
        .where(
          and(
            eq(users.id, token.userId),
            isNull(users.emailVerifiedAt),
            ownerId
              ? and(
                  isNull(users.email),
                  isNotNull(users.telegramSubject),
                  or(isNull(users.bannedAt), lte(users.bannedUntil, now)),
                )
              : undefined,
          ),
        )
        .returning({ id: users.id });

      return Boolean(user);
    });
  }

  async savePasswordResetToken(data: NewPasswordResetToken): Promise<boolean> {
    const createdAt = new Date();
    const cooldownBefore = new Date(createdAt.getTime() - 60_000);

    const [saved] = await this.databaseService.db
      .insert(passwordResetTokens)
      .values({ ...data, createdAt })
      .onConflictDoUpdate({
        target: passwordResetTokens.userId,
        set: {
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          createdAt,
        },
        setWhere: lte(passwordResetTokens.createdAt, cooldownBefore),
      })
      .returning({ userId: passwordResetTokens.userId });

    return Boolean(saved);
  }

  async resetPasswordByTokenHash(
    tokenHash: string,
    passwordHash: string,
    now = new Date(),
  ): Promise<boolean> {
    return this.databaseService.db.transaction(async (tx) => {
      const [token] = await tx
        .delete(passwordResetTokens)
        .where(
          and(eq(passwordResetTokens.tokenHash, tokenHash), gt(passwordResetTokens.expiresAt, now)),
        )
        .returning({ userId: passwordResetTokens.userId });

      if (!token) {
        return false;
      }

      await tx
        .update(users)
        .set({ passwordHash, updatedAt: now })
        .where(eq(users.id, token.userId));
      await revokeUserSessions(tx, token.userId, now);

      return true;
    });
  }
}

type AuthTransaction = Parameters<Parameters<DatabaseService['db']['transaction']>[0]>[0];

export async function revokeUserSessions(tx: AuthTransaction, userId: string, now: Date) {
  await tx.delete(sessions).where(eq(sessions.userId, userId));
  await stopUserTorrentSessions(tx, userId, now);
}

async function stopUserTorrentSessions(tx: AuthTransaction, userId: string, now: Date) {
  await tx
    .update(torrentSessions)
    .set({
      state: 'stopping',
      version: sql`${torrentSessions.version} + 1`,
      updatedAt: now,
      cleanupAfter: now,
    })
    .where(
      and(
        eq(torrentSessions.ownerId, userId),
        inArray(torrentSessions.state, [...activeTorrentStates, 'failed']),
      ),
    );
}
