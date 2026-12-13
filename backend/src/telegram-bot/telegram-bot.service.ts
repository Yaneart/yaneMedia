import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { ContinueWatchingService } from '../continue-watching/continue-watching.service';
import { DatabaseService } from '../database/database.service';
import { FavoritesService } from '../favorites/favorites.service';
import { MediaService } from '../media/media.service';
import { TelegramBotAccounts } from './telegram-bot-accounts';
import { TelegramBotApi, TelegramBotError, type BotButton } from './telegram-bot-api';
import { telegramBotMutes } from './telegram-bot.schema';

type ChatMessage = {
  chat?: { id?: number; type?: string };
  from?: { id?: number; is_bot?: boolean };
  text?: string;
};

export type BotUpdate = {
  message?: ChatMessage;
  callback_query?: {
    id?: string;
    data?: string;
    from?: ChatMessage['from'];
    message?: ChatMessage;
  };
};

const profilePath = '/profile#telegram-bot';
const mediaAction = /^(save|mute|unmute):([\w-]{1,44})$/;
const menuButton = { text: 'Главное меню', callback_data: 'menu' } satisfies BotButton;

@Injectable()
export class TelegramBotService {
  constructor(
    private readonly bot: TelegramBotApi,
    private readonly accounts: TelegramBotAccounts,
    private readonly media: MediaService,
    private readonly favorites: FavoritesService,
    private readonly progress: ContinueWatchingService,
    private readonly database: DatabaseService,
  ) {}

  async handle(update: BotUpdate) {
    const callback = update?.callback_query;
    const message = callback ? callback.message : update?.message;
    const sender = callback ? callback.from : message?.from;
    if (
      message?.chat?.type !== 'private' ||
      sender?.is_bot !== false ||
      typeof sender.id !== 'number' ||
      !Number.isSafeInteger(sender.id) ||
      sender.id <= 0 ||
      message.chat.id !== sender.id
    )
      return;

    const chatId = String(sender.id);
    try {
      if (callback && typeof callback.id === 'string') {
        await this.handleCallback(chatId, callback.id, callback.data);
      } else if (typeof message.text === 'string') {
        await this.handleMessage(chatId, message.text.trim());
      }
    } catch (error) {
      // A blocked bot or an expired callback cannot be recovered by redelivering the update.
      if (!(error instanceof TelegramBotError) || ![400, 403].includes(error.status)) throw error;
    }
  }

  private async handleMessage(chatId: string, text: string) {
    const [, rawCommand, argument] = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text) ?? [];
    const command = rawCommand?.toLowerCase();
    switch (command) {
      case 'continue':
      case 'notifications':
        return this.openAccountFeature(chatId, command);
      case 'start':
        if (argument && !(await this.accounts.byChat(chatId))) {
          if (await this.accounts.connect(chatId, argument)) return this.sendMenu(chatId, true);
          return this.sendAccountLink(
            chatId,
            'Ссылка недействительна или истекла. Создай новую в профиле.',
          );
        }
        return this.sendMenu(chatId);
      case 'help':
      case 'menu':
        return this.sendMenu(chatId);
      case 'search':
        return argument ? this.search(chatId, argument) : this.promptSearch(chatId);
      default:
        return text.startsWith('/')
          ? this.bot.send(chatId, 'Выбери действие в меню или отправь название для поиска.', [
              [menuButton],
            ])
          : this.search(chatId, text);
    }
  }

  private sendMenu(chatId: string, connected = false) {
    const greeting = connected ? 'Аккаунт подключён!' : 'Привет! Что хочешь посмотреть?';
    return this.bot.send(
      chatId,
      greeting +
        '\n\nНапиши название фильма, сериала или аниме прямо в чат. Например, «Разделение». Я покажу, что нашлось, и дам ссылки на yaneMedia.',
      [
        [{ text: 'Продолжить просмотр', callback_data: 'continue' }],
        [{ text: 'Уведомления', callback_data: 'notifications' }],
      ],
    );
  }

  private promptSearch(chatId: string) {
    return this.bot.send(chatId, 'Напиши название. Например, «Разделение».', [[menuButton]]);
  }

  private sendAccountLink(chatId: string, message: string) {
    return this.bot.send(chatId, message, [
      [{ text: 'Подключить аккаунт', url: this.bot.siteUrl(profilePath) }],
      [menuButton],
    ]);
  }

  private async openAccountFeature(chatId: string, feature: 'continue' | 'notifications') {
    const account = await this.accounts.byChat(chatId);
    if (!account)
      return this.sendAccountLink(
        chatId,
        feature === 'continue'
          ? 'Подключи аккаунт yaneMedia, чтобы вернуться к просмотру с места остановки.'
          : 'Подключи аккаунт yaneMedia, чтобы получать уведомления о релизах из избранного.',
      );
    if (feature === 'continue') return this.continueWatching(account.userId, chatId);
    return this.sendSettings(account.userId, chatId, account.mode);
  }

  private async search(chatId: string, input: string) {
    const title = input.trim();
    if (title.length < 2 || title.length > 100) {
      return this.bot.send(chatId, 'Отправь название длиной от 2 до 100 символов.', [[menuButton]]);
    }
    const matches = (await this.media.searchMedia({ title, limit: 5 })).slice(0, 5);
    if (!matches.length)
      return this.bot.send(
        chatId,
        'Ничего не нашлось. Попробуй другое название или отправь его без года.',
        [[menuButton]],
      );

    const account = await this.accounts.byChat(chatId);
    const buttons = matches.map((item, index) => {
      const row: BotButton[] = [
        { text: `Открыть ${index + 1}`, url: this.bot.mediaUrl(item.slug) },
      ];
      if (account && mediaAction.test('save:' + item.mediaRef)) {
        row.push({
          text: 'В избранное',
          callback_data: this.bot.action(account.userId, 'save:' + item.mediaRef),
        });
      }
      return row;
    });
    if (!account)
      buttons.push([
        { text: 'Подключить аккаунт для избранного', url: this.bot.siteUrl(profilePath) },
      ]);
    buttons.push([menuButton]);

    return this.bot.send(
      chatId,
      matches
        .map(
          (item, index) =>
            `${index + 1}. ${item.title.slice(0, 320)}${item.year ? ` (${item.year})` : ''}`,
        )
        .join('\n'),
      buttons,
    );
  }

  private async continueWatching(userId: string, chatId: string) {
    const entries = (await this.progress.listEntries(userId)).slice(0, 5);
    const summaries = await Promise.allSettled(
      entries.map((entry) => this.media.getSummaryByRef(entry.mediaRef, 1_000)),
    );
    const buttons = entries.flatMap((entry, index) => {
      const result = summaries[index];
      if (result.status !== 'fulfilled' || !result.value.summary) return [];
      const episode = entry.episode;
      const summary = result.value.summary;
      return [
        [
          {
            text: summary.title.slice(0, 42) + (episode ? ` · серия ${episode.episodeNumber}` : ''),
            url: this.bot.mediaUrl(summary.slug, episode?.episodeNumber, episode?.seasonNumber),
          },
        ],
      ];
    });
    const message = buttons.length
      ? 'Продолжить просмотр'
      : entries.length
        ? 'Не удалось загрузить сохранённые тайтлы. Попробуйте позже.'
        : 'В аккаунте пока нет незаконченных просмотров.';
    return this.bot.send(chatId, message, [...buttons, [menuButton]]);
  }

  private async sendSettings(userId: string, chatId: string, mode: string) {
    const choices = { instant: 'Сразу', daily: 'Сводка', off: 'Выключить' };
    const buttons: BotButton[][] = [
      Object.entries(choices).map(([key, label]) => ({
        text: key === mode ? '✓ ' + label : label,
        callback_data: this.bot.action(userId, 'mode:' + key),
      })),
    ];
    const { rows } = await this.database.db.execute<{ mediaRef: string; title: string }>(sql`
      select m.media_ref as "mediaRef", coalesce(n.title, w.slug) as title
      from telegram_bot_mutes m join media_works w on w.media_ref = m.media_ref
      left join lateral (select title from release_notifications
        where user_id = m.user_id and media_ref = m.media_ref order by created_at desc limit 1) n on true
      where m.user_id = ${userId} order by title limit 10
    `);
    for (const row of rows) {
      if (mediaAction.test('unmute:' + row.mediaRef))
        buttons.push([
          {
            text: 'Включить: ' + row.title.slice(0, 42),
            callback_data: this.bot.action(userId, 'unmute:' + row.mediaRef),
          },
        ]);
    }
    buttons.push([{ text: 'Настройки профиля', url: this.bot.siteUrl(profilePath) }], [menuButton]);
    return this.bot.send(
      chatId,
      'Сводка с завтрашними сериями из избранного приходит после 20:00 МСК. Напоминания о фильмах приходят в день премьеры. В профиле должны быть включены уведомления о релизах.',
      buttons,
    );
  }

  private async handleCallback(chatId: string, id: string, data?: string) {
    if (data === 'menu') {
      await this.bot.answer(id);
      return this.sendMenu(chatId);
    }
    if (data === 'search') {
      return this.bot.answer(id, 'Напиши название. Например, «Разделение».');
    }
    if (data === 'continue' || data === 'notifications') {
      await this.bot.answer(id);
      return this.openAccountFeature(chatId, data);
    }
    const account = await this.accounts.byChat(chatId);
    if (!account) return this.bot.answer(id, 'Подключите бота в профиле.');
    const { userId } = account;
    const actionData = data?.slice(0, data.lastIndexOf(':'));
    if (!actionData || this.bot.action(userId, actionData) !== data) {
      return this.bot.answer(id, 'Кнопка устарела. Откройте меню заново.');
    }
    const mode = actionData.slice(5);
    if (
      actionData.startsWith('mode:') &&
      (mode === 'instant' || mode === 'daily' || mode === 'off')
    ) {
      await this.accounts.setMode(userId, mode, chatId);
      return this.bot.answer(id, 'Настройка сохранена.');
    }
    const action = mediaAction.exec(actionData);
    if (!action) return this.bot.answer(id);
    const [, kind, mediaRef] = action;
    if (kind === 'save') {
      await this.favorites.addMediaRefs(userId, [mediaRef]);
      return this.bot.answer(id, 'Добавлено в избранное.');
    }
    if (kind === 'mute') {
      await this.database.db.execute(sql`
        insert into telegram_bot_mutes (user_id, media_ref)
        select a.user_id, f.media_ref from telegram_bot_accounts a
        join favorites f on f.user_id = a.user_id
        where a.user_id = ${userId} and a.chat_id = ${chatId} and f.media_ref = ${mediaRef}
        on conflict do nothing
      `);
      return this.bot.answer(id, 'Уведомления об этом тайтле в Telegram отключены.');
    }
    await this.database.db
      .delete(telegramBotMutes)
      .where(and(eq(telegramBotMutes.userId, userId), eq(telegramBotMutes.mediaRef, mediaRef)));
    return this.bot.answer(id, 'Уведомления об этом тайтле снова включены.');
  }
}
