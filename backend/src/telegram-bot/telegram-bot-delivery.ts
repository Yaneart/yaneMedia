import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { TelegramBotApi, TelegramBotError } from './telegram-bot-api';
import { telegramBotAccounts, telegramBotDeliveries } from './telegram-bot.schema';

type Release = {
  notificationId: string;
  releaseDate: string;
  mediaRef: string;
  slug: string;
  title: string;
  event: 'episode-tomorrow' | 'movie-today' | 'movie-soon';
  episode: number | null;
  season: number | null;
};

const eligibleRelease = (day: ReturnType<typeof sql>) => sql`
  from release_notifications n
  join favorites f on f.user_id = n.user_id and f.media_ref = n.media_ref
  join media_works w on w.media_ref = n.media_ref and w.redirect_media_ref is null
  where n.user_id = a.user_id and (
    (n.event = 'episode-tomorrow' and n.release_date = ${day} + 1)
    or (n.event = 'movie-soon' and n.release_date = ${day} + 3)
    or (n.event = 'movie-today' and n.release_date between
      ${day} - case when a.mode = 'daily' then 1 else 0 end and ${day})
  )
    and (n.created_at >= a.enabled_at or n.release_date > (a.enabled_at at time zone 'Europe/Moscow')::date)
    and not exists (select 1 from telegram_bot_mutes m
      where m.user_id = n.user_id and m.media_ref = n.media_ref)
    and not exists (select 1 from telegram_bot_deliveries d
      where d.notification_id = n.id and d.release_date = n.release_date)
`;

@Injectable()
export class TelegramBotDelivery implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotDelivery.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly bot: TelegramBotApi,
  ) {}

  onApplicationBootstrap() {
    if (this.bot.enabled) this.schedule();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.active = this.deliver()
        .catch(() => this.logger.warn('Telegram release delivery failed'))
        .finally(() => this.schedule());
    }, 60_000).unref();
  }

  private async deliver(now = new Date()) {
    const moscow = sql`(${now.toISOString()}::timestamptz at time zone 'Europe/Moscow')`;
    const day = sql`${moscow}::date`;
    const eligibility = eligibleRelease(day);
    const canDeliver = sql`
      a.chat_id is not null and u.release_notifications_enabled and not ('release.telegram' = any(u.muted_notifications))
      and (u.banned_at is null or u.banned_until <= now())
      and (a.mode = 'instant' or (a.mode = 'daily'
        and a.last_digest_on is distinct from ${day} and ${moscow}::time >= time '20:00'))
    `;
    const { rows } = await this.database.db.execute<{ userId: string }>(sql`
      select a.user_id as "userId" from telegram_bot_accounts a join users u on u.id = a.user_id
      where ${canDeliver} and exists (select 1 ${eligibility})
      order by a.user_id limit 40
    `);
    for (const { userId } of rows) {
      if (this.stopped) return;
      try {
        await this.sendPending(userId, { canDeliver, eligibility, day });
      } catch (error) {
        this.logger.warn('Telegram release message could not be sent');
        if (error instanceof TelegramBotError && error.status === 429) return;
      }
    }
  }

  private async sendPending(
    userId: string,
    {
      canDeliver,
      eligibility,
      day,
    }: Record<'canDeliver' | 'eligibility' | 'day', ReturnType<typeof sql>>,
  ) {
    await this.database.db.transaction(async (tx) => {
      const {
        rows: [account],
      } = await tx.execute<{ chatId: string; mode: 'instant' | 'daily' }>(sql`
        select a.chat_id as "chatId", a.mode from telegram_bot_accounts a join users u on u.id = a.user_id
        where a.user_id = ${userId} and ${canDeliver} for update of a skip locked
      `);
      if (!account) return;
      const daily = account.mode === 'daily';
      const { rows } = await tx.execute<Release>(sql`
        select n.id as "notificationId", n.release_date as "releaseDate", n.media_ref as "mediaRef",
          w.slug, n.title, n.event, n.episode, n.season
        from telegram_bot_accounts a,
        lateral (select n.* ${eligibility} order by n.release_date, n.id limit ${daily ? 100 : 1}) n
        join media_works w on w.media_ref = n.media_ref
        where a.user_id = ${userId}
        order by n.release_date, n.id
      `);
      if (!rows.length) return;
      const shown = rows.slice(0, 10);
      const lines = shown.map((release) => {
        const title = release.title.slice(0, 250);
        const label =
          release.event === 'episode-tomorrow'
            ? `завтра выйдет серия ${release.episode}`
            : release.event === 'movie-soon'
              ? 'скоро премьера'
              : 'дата премьеры';
        return `${title} · ${label} · ${release.releaseDate.split('-').reverse().join('.')}`;
      });
      if (daily) {
        lines.unshift(
          rows.every((release) => release.event === 'episode-tomorrow')
            ? 'Завтра выйдут серии из избранного'
            : 'Сводка релизов из избранного',
        );
      }
      if (rows.length > shown.length)
        lines.push(`Ещё ${rows.length - shown.length} в уведомлениях сайта.`);
      const buttons = shown.map((release) => [
        {
          text: daily
            ? release.title + (release.episode ? ' · серия ' + release.episode : '')
            : release.episode
              ? 'Открыть серию'
              : 'Открыть фильм',
          url: this.bot.mediaUrl(release.slug, release.episode, release.season),
        },
        {
          text: 'Не напоминать',
          callback_data: this.bot.action(userId, 'mute:' + release.mediaRef),
        },
      ]);
      try {
        await this.bot.send(account.chatId, lines.join('\n'), buttons);
      } catch (error) {
        if (!(error instanceof TelegramBotError) || error.status !== 403) throw error;
        await tx
          .update(telegramBotAccounts)
          .set({ mode: 'off', enabledAt: null })
          .where(eq(telegramBotAccounts.userId, userId));
        return;
      }
      await tx
        .insert(telegramBotDeliveries)
        .values(rows.map(({ notificationId, releaseDate }) => ({ notificationId, releaseDate })))
        .onConflictDoNothing();
      if (daily)
        await tx
          .update(telegramBotAccounts)
          .set({ lastDigestOn: day })
          .where(eq(telegramBotAccounts.userId, userId));
    });
  }
}
