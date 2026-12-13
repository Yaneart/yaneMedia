import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { users } from '../users/entities/user.entity';
import { TelegramBotApi } from './telegram-bot-api';
import { telegramBotAccounts as accounts, type TelegramDeliveryMode } from './telegram-bot.schema';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const BOT_LINK_TOKEN = /^[\w-]{32}$/;

@Injectable()
export class TelegramBotAccounts {
  constructor(
    private readonly database: DatabaseService,
    private readonly bot: TelegramBotApi,
  ) {}

  async settings(userId: string) {
    if (!this.bot.enabled) return { available: false, connected: false, mode: 'off' as const };
    const [account] = await this.database.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, userId));
    return {
      available: true,
      connected: Boolean(account?.chatId),
      mode: account?.mode ?? 'off',
      botUrl: `https://t.me/${this.bot.username}`,
    };
  }

  async createLink(userId: string) {
    if (!this.bot.enabled) throw new ServiceUnavailableException();
    const token = randomBytes(24).toString('base64url');
    const fields = { linkHash: hash(token), linkExpiresAt: new Date(Date.now() + 10 * 60_000) };
    const changed = await this.database.db
      .insert(accounts)
      .values({ userId, ...fields })
      .onConflictDoUpdate({
        target: accounts.userId,
        set: fields,
        setWhere: isNull(accounts.chatId),
      })
      .returning({ userId: accounts.userId });
    if (!changed.length) throw new ConflictException('Этот профиль уже подключён к боту.');
    return { url: `https://t.me/${this.bot.username}?start=${token}` };
  }

  async connect(chatId: string, token: string) {
    if (!BOT_LINK_TOKEN.test(token)) return false;
    try {
      const changed = await this.database.db
        .update(accounts)
        .set({ chatId, linkHash: null, linkExpiresAt: null })
        .where(
          and(
            eq(accounts.linkHash, hash(token)),
            isNull(accounts.chatId),
            gt(accounts.linkExpiresAt, sql`now()`),
            sql`exists (select 1 from users u where u.id = ${accounts.userId}
            and (u.banned_at is null or u.banned_until <= now()))`,
          ),
        )
        .returning({ userId: accounts.userId });
      return changed.length === 1;
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') return false;
      throw error;
    }
  }

  async byChat(chatId: string) {
    const [account] = await this.database.db
      .select({ userId: accounts.userId, mode: accounts.mode })
      .from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId))
      .where(
        and(
          eq(accounts.chatId, chatId),
          or(isNull(users.bannedAt), sql`${users.bannedUntil} <= now()`),
        ),
      );
    return account;
  }

  async setMode(userId: string, mode: TelegramDeliveryMode, chatId?: string) {
    if (!this.bot.enabled) throw new ServiceUnavailableException();
    const changed = await this.database.db
      .update(accounts)
      .set({
        mode,
        enabledAt: mode === 'off' ? null : sql`coalesce(${accounts.enabledAt}, now())`,
      })
      .where(
        and(
          eq(accounts.userId, userId),
          chatId ? eq(accounts.chatId, chatId) : sql`${accounts.chatId} is not null`,
        ),
      )
      .returning({ mode: accounts.mode });
    if (!changed.length) throw new ConflictException('Сначала подключите чат с ботом.');
    return this.settings(userId);
  }

  async disconnect(userId: string) {
    await this.database.db.delete(accounts).where(eq(accounts.userId, userId));
  }
}
