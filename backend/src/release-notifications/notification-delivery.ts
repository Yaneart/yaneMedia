import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { FriendsService } from '../friends/friends.service';
import { FriendsSocket } from '../friends/friends.socket';
import { MediaCommentsRepository } from '../media-comments/media-comments.repository';
import { TelegramBotApi, TelegramBotError } from '../telegram-bot/telegram-bot-api';
import { PushNotificationsService } from './push-notifications.service';

const labels = {
  request: 'Заявка в друзья',
  accept: 'Заявка в друзья принята',
  invite: 'Приглашение смотреть вместе',
  join: 'Запрос на совместный просмотр',
  reply: 'Ответ на комментарий',
};
type Sender = { displayName: string; handle: string; avatarUrl: string | null };

@Injectable()
export class NotificationDelivery implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationDelivery.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly friends: FriendsService,
    private readonly comments: MediaCommentsRepository,
    private readonly live: FriendsSocket,
    private readonly push: PushNotificationsService,
    private readonly bot: TelegramBotApi,
  ) {}

  onModuleInit() {
    this.friends.notices.on('friend', this.social).on('room', this.social);
    this.comments.notices.on('reply', this.reply);
  }

  onModuleDestroy() {
    this.friends.notices.off('friend', this.social).off('room', this.social);
    this.comments.notices.off('reply', this.reply);
  }

  private failed = () => this.logger.warn('Notification delivery failed');

  private social = (
    user: string,
    actor: string,
    kind: Exclude<keyof typeof labels, 'reply'>,
    title?: string,
    expires?: number,
  ) => {
    void this.friends
      .roomProfiles([actor])
      .then(([sender]) => {
        if (sender) return this.deliver(user, kind, sender, title, '/#notifications', expires);
      })
      .catch(this.failed);
  };

  private reply = (user: string, id: string) => {
    this.live.notify(user, 'replies');
    void this.comments
      .replies(user, id)
      .then(({ items: [reply] }) => {
        if (!reply) return;
        const { displayName, handle, avatarUrl, preview, slug } = reply;
        return this.deliver(
          user,
          'reply',
          { displayName, handle, avatarUrl },
          preview,
          '/media/' + encodeURIComponent(slug) + '#comment-' + id,
        );
      })
      .catch(this.failed);
  };

  private async deliver(
    user: string,
    kind: keyof typeof labels,
    sender: Sender,
    detail: string | undefined,
    path: string,
    expires?: number,
  ) {
    const {
      rows: [settings],
    } = await this.database.db.execute<{ muted: string[]; chat: string | null }>(sql`
      select u.muted_notifications as muted, a.chat_id as chat from users u
      left join telegram_bot_accounts a on a.user_id = u.id and a.mode <> 'off'
      where u.id = ${user} and (u.banned_at is null or u.banned_until <= now())
    `);
    if (!settings) return;
    const enabled = (channel: string) => !settings.muted.includes(kind + '.' + channel);
    const title = labels[kind];
    const body = sender.displayName + (detail ? ' · ' + detail : ' · @' + sender.handle);
    const id = randomUUID();
    if (settings.chat && this.bot.enabled && enabled('telegram')) {
      void this.telegram(user, settings.chat, title + '\n' + body, path).catch(this.failed);
    }
    const active = await this.live.showNotice(
      user,
      id,
      enabled('site') ? { title, sender, detail, path } : null,
    );
    if (!active && enabled('push')) {
      const ttl = expires ? Math.floor((expires - Date.now()) / 1000) : 86400;
      if (ttl > 0) await this.push.sendSocial(user, { id, title, body, path, ttl });
    }
  }

  private async telegram(user: string, chat: string, text: string, path: string) {
    try {
      await this.bot.send(chat, text, [
        [{ text: 'Открыть в yaneMedia', url: this.bot.siteUrl(path) }],
      ]);
    } catch (error) {
      if (!(error instanceof TelegramBotError) || error.status !== 403) throw error;
      await this.database.db.execute(sql`
        update telegram_bot_accounts set mode = 'off', enabled_at = null
        where user_id = ${user} and chat_id = ${chat}
      `);
    }
  }
}
