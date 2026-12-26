import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { ContinueWatchingService } from '../continue-watching/continue-watching.service';
import { DatabaseService } from '../database/database.service';
import { favorites } from '../favorites/entities/favorite.entity';
import { FavoritesService } from '../favorites/favorites.service';
import { artworkUrl } from '../media/assets/external-artwork.service';
import { MediaCatalogService } from '../media/catalog/media-catalog.service';
import type { MediaSummaryDto } from '../media/dto/media-summary.dto';
import { MEDIA_REF_PATTERN, type MediaRefType } from '../media/media-ref';
import { MediaService } from '../media/media.service';
import { TelegramBotAccounts } from './telegram-bot-accounts';
import { TelegramBotApi, TelegramBotError, type BotButton } from './telegram-bot-api';
import { telegramBotMutes } from './telegram-bot.schema';
import { writeUserMedia } from '../user-media/user-media-write';

type ChatMessage = {
  chat?: { id?: number; type?: string };
  from?: { id?: number; is_bot?: boolean };
  message_id?: number;
  text?: string;
};

type InlineQuery = { id: string; query: string; offset: string };

export type BotUpdate = {
  inline_query?: InlineQuery;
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
const watchButton = {
  text: 'Что посмотреть?',
  callback_data: 'watch',
  style: 'primary',
} satisfies BotButton;
const watchTypes = { movie: 'Фильм', series: 'Сериал', anime: 'Аниме' };
const watchPageSize = 3;
const favoritesPageSize = 5;

function mediaTitle(item: MediaSummaryDto, maxLength = 320) {
  const title =
    item.title.length > maxLength ? item.title.slice(0, maxLength - 1) + '…' : item.title;
  return title + (item.year ? ` (${item.year})` : '');
}

function mediaDescription(item: MediaSummaryDto, maxLength: number) {
  const description = item.shortDescription?.replace(/\s+/g, ' ').trim() ?? '';
  return description.length > maxLength ? description.slice(0, maxLength - 1) + '…' : description;
}

function genreKey(genre: string) {
  return genre.trim().toLocaleLowerCase('ru');
}

function shareButton(item: MediaSummaryDto): BotButton {
  return {
    text: 'Поделиться',
    switch_inline_query_chosen_chat: {
      query: mediaTitle(item, 90),
      allow_user_chats: true,
      allow_group_chats: true,
      allow_channel_chats: true,
    },
  };
}

function mediaDetails(item: MediaSummaryDto) {
  const rating = item.rating ? ' · ★ ' + item.rating.value + '/' + item.rating.scale : '';
  return [watchTypes[item.type], ...item.genres.slice(0, 3)].join(' · ').slice(0, 180) + rating;
}

@Injectable()
export class TelegramBotService {
  constructor(
    private readonly bot: TelegramBotApi,
    private readonly accounts: TelegramBotAccounts,
    private readonly media: MediaService,
    private readonly favorites: FavoritesService,
    private readonly progress: ContinueWatchingService,
    private readonly database: DatabaseService,
    private readonly catalog: MediaCatalogService,
  ) {}

  async handle(update: BotUpdate) {
    try {
      if (update?.inline_query) return await this.handleInline(update.inline_query);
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
      if (callback && typeof callback.id === 'string') {
        await this.handleCallback(chatId, callback.id, callback.data, message.message_id);
      } else if (typeof message.text === 'string') {
        await this.handleMessage(chatId, message.text.trim());
      }
    } catch (error) {
      // A blocked bot or an expired callback cannot be recovered by redelivering the update.
      if (!(error instanceof TelegramBotError) || ![400, 403].includes(error.status)) throw error;
    }
  }

  private async handleInline({ id, query, offset }: InlineQuery) {
    if (!id || typeof id !== 'string' || typeof query !== 'string') return;
    const title = query.trim();
    if (offset || title.length < 2 || title.length > 100) return this.bot.answerInline(id, []);
    let items: MediaSummaryDto[];
    try {
      if (title.startsWith('card:')) {
        const ref = title.slice(5);
        if (!MEDIA_REF_PATTERN.test(ref)) return this.bot.answerInline(id, []);
        const card = (await this.resolveCards([ref])).get(ref);
        items = card ? [card] : [];
      } else {
        const dated = /^(.+?)\s+\((\d{4})\)$/.exec(title);
        if (dated) {
          const name = dated[1].replace(/…$/, '');
          items = await this.media.searchMedia({ title: name, year: Number(dated[2]), limit: 10 });
          const exact = items.filter(
            (item) => mediaTitle(item, 90).toLowerCase() === title.toLowerCase(),
          );
          if (exact.length) items = exact;
        } else {
          items = await this.media.searchMedia({ title, limit: 10 });
        }
        const unique = [...new Map(items.map((item) => [item.mediaRef, item])).values()].slice(
          0,
          10,
        );
        items = await this.searchCards(unique);
      }
    } catch (error) {
      if (!(error instanceof BadRequestException || error instanceof ServiceUnavailableException))
        throw error;
      return this.bot.answerInline(id, []);
    }
    await this.bot.answerInline(
      id,
      items.map((item) => this.inlineResult(item, items.length === 1)),
    );
  }

  private inlineResult(item: MediaSummaryDto, single: boolean) {
    const title = mediaTitle(item);
    const url = this.bot.mediaUrl(item.slug);
    const description = mediaDetails(item);
    const caption = [title, description, '', mediaDescription(item, 400)].join('\n').trimEnd();
    const entities = [
      { type: 'text_link', offset: 0, length: title.length, url },
      { type: 'bold', offset: 0, length: title.length },
    ];
    const common = {
      id: createHash('sha256').update(item.mediaRef).digest('hex'),
      title,
      description,
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Открыть в yaneMedia', url, style: 'primary' }],
          [shareButton(item)],
        ],
      },
    };
    const photo = this.posterUrl(item.poster?.url);
    if (photo && !single) {
      return {
        ...common,
        type: 'photo',
        photo_url: photo,
        thumbnail_url: photo,
        caption,
        caption_entities: entities,
      };
    }
    return {
      ...common,
      type: 'article',
      thumbnail_url: photo,
      input_message_content: {
        message_text: caption,
        entities,
        link_preview_options: photo
          ? { url: photo, prefer_large_media: true, show_above_text: true }
          : { is_disabled: true },
      },
    };
  }

  private posterUrl(poster?: string) {
    if (!poster) return;
    if (/^\/api\/v1\/media\/assets\/poster\/[a-f0-9]{64}\.(webp|jpg|png)$/.test(poster))
      return this.bot.siteUrl(poster + '/telegram-v1.jpg');

    const external = artworkUrl(poster);
    if (!external || external.search || !/\.jpe?g$/i.test(external.pathname)) return;
    if (external.hostname === 'image.tmdb.org')
      external.pathname = external.pathname.replace('/t/p/original/', '/t/p/w500/');
    return external.href;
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
    return this.bot.send(
      chatId,
      'yaneMedia\n\n' +
        (connected ? 'Аккаунт подключён!\n\n' : '') +
        'Напиши название фильма, сериала или аниме.\nНапример, «Разделение».',
      [
        [watchButton],
        [{ text: 'Моё избранное', callback_data: 'favorites:0' }],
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
          : 'Подключи аккаунт yaneMedia, чтобы получать личные уведомления и напоминания о релизах.',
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

    if (matches.length === 1)
      return this.sendMediaCard(chatId, (await this.searchCards(matches))[0]);
    return this.bot.send(chatId, 'Результаты поиска', [...this.titleRows(matches), [menuButton]]);
  }

  private titleRows(items: MediaSummaryDto[]): BotButton[][] {
    return items.map((item) => {
      const text = mediaTitle(item, 46);
      return [
        MEDIA_REF_PATTERN.test(item.mediaRef)
          ? { text, callback_data: `card:${item.mediaRef}` }
          : { text, url: this.bot.mediaUrl(item.slug) },
      ];
    });
  }

  private async searchCards(items: MediaSummaryDto[]) {
    // Only recheck the grid when search returned artwork from a different provider.
    const refs = items
      .filter((item) => {
        if (!MEDIA_REF_PATTERN.test(item.mediaRef)) return false;
        const source = item.type === 'anime' ? 'https://shikimori.io/' : 'https://image.tmdb.org/';
        return items.length === 1 || !item.poster?.url.startsWith(source);
      })
      .map((item) => item.mediaRef);
    if (!refs.length) return items;
    const cards = await this.resolveCards(refs);
    return items.map((item) => cards.get(item.mediaRef) ?? item);
  }

  private async resolveCards(refs: string[]) {
    const result = await this.catalog.resolveMediaRefs(refs).catch((error: unknown) => {
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException)
        return null;
      throw error;
    });
    const cards = await Promise.all((result?.items ?? []).map((item) => this.cardArtwork(item)));
    const byRef = new Map(cards.map((item) => [item.mediaRef, item]));
    for (const { requestIndex, item } of result?.matches ?? []) {
      const card = byRef.get(item.mediaRef);
      if (card) byRef.set(refs[requestIndex], card);
    }
    return byRef;
  }

  private async showMediaCard(chatId: string, mediaRef: string) {
    const item = (await this.resolveCards([mediaRef])).get(mediaRef);
    if (!item) {
      return this.bot.send(chatId, 'Не удалось загрузить карточку. Её можно открыть на сайте.', [
        [{ text: 'Открыть в yaneMedia', style: 'primary', url: this.bot.mediaUrl(mediaRef) }],
        [menuButton],
      ]);
    }

    return this.sendMediaCard(chatId, item);
  }

  private async cardArtwork(item: MediaSummaryDto) {
    if (item.poster && !item.poster.url.startsWith('/api/') && item.rating) return item;
    const fresh = await this.media.getSummaryByRef(item.mediaRef, 1000).catch(() => null);
    const summary = fresh?.summary;
    if (!summary) return item;
    return {
      ...item,
      poster: this.posterUrl(summary.poster?.url) ? summary.poster : item.poster,
      rating: item.rating ?? summary.rating,
    };
  }

  private async sendMediaCard(chatId: string, item: MediaSummaryDto) {
    const account = await this.accounts.byChat(chatId);
    const url = this.bot.mediaUrl(item.slug);
    const text = [mediaTitle(item), mediaDetails(item)];
    const buttons: BotButton[][] = [
      [{ text: 'Открыть в yaneMedia', url, style: 'primary' }],
      [shareButton(item)],
    ];
    const saved =
      account &&
      (await this.database.db.$count(
        favorites,
        and(eq(favorites.userId, account.userId), eq(favorites.mediaRef, item.mediaRef)),
      ));
    const save = 'save:' + item.mediaRef;
    if (!account) {
      buttons.push([
        { text: 'Подключить аккаунт для избранного', url: this.bot.siteUrl(profilePath) },
      ]);
    } else if (!saved && mediaAction.test(save)) {
      buttons[1].unshift({
        text: 'В избранное',
        callback_data: this.bot.action(account.userId, save),
      });
    }
    buttons.push([menuButton]);
    if (saved) text.push('✓ В избранном');
    const description = mediaDescription(item, 400);
    if (description) text.push('', description);
    const caption = text.join('\n');
    const poster = this.posterUrl(item.poster?.url);
    return poster
      ? this.bot.sendPoster(chatId, poster, caption, buttons)
      : this.bot.send(chatId, caption, buttons);
  }

  private async suggest(
    chatId: string,
    type: MediaRefType,
    {
      page,
      seed = randomBytes(8).toString('hex'),
      genreId,
      messageId,
    }: { page: string; seed?: string; genreId?: string; messageId?: number },
  ) {
    const catalog = await this.catalog.getCatalog(type).catch((error: unknown) => {
      if (error instanceof ServiceUnavailableException) return null;
      throw error;
    });
    const distinct = [...new Map(catalog?.items.map((item) => [item.mediaRef, item])).values()];
    const genres = [
      ...new Map(
        distinct.flatMap((item) =>
          item.genres.map((title) => [genreKey(title), title.trim()] as const),
        ),
      ),
    ]
      .filter(([key]) => key)
      .sort((a, b) => a[1].localeCompare(b[1], 'ru'))
      .map(([key, title]) => ({
        key,
        title,
        id: createHash('sha256').update(key).digest('hex').slice(0, 12),
      }));

    if (page === 'genres') {
      const choices = genres.map(({ id, title }) => ({
        text: title,
        callback_data: `watch:${type}:0:${seed}:${id}`,
      }));
      const buttons: BotButton[][] = [];
      for (let index = 0; index < choices.length; index += 2) {
        buttons.push(choices.slice(index, index + 2));
      }
      buttons.push([{ text: 'Все жанры', callback_data: `watch:${type}:0` }], [menuButton]);
      return this.bot.send(
        chatId,
        genres.length ? 'Выбери жанр' : 'Для этой категории пока нет жанров.',
        buttons,
        messageId,
      );
    }

    const offset = Number(page);
    const genre = genres.find(({ id }) => id === genreId);
    const available = distinct
      .filter((item) => !genreId || item.genres.some((title) => genreKey(title) === genre?.key))
      .map((item) => ({
        item,
        rank: createHash('sha256').update(seed).update(item.mediaRef).digest(),
      }))
      .sort((a, b) => Buffer.compare(a.rank, b.rank));
    const items = available.slice(offset, offset + watchPageSize).map(({ item }) => item);
    if (!items.length) {
      return this.bot.send(
        chatId,
        'Сейчас нет вариантов для этой подборки.',
        [[{ text: 'Все жанры', callback_data: `watch:${type}:0` }], [watchButton], [menuButton]],
        messageId,
      );
    }

    const buttons = this.titleRows(items);
    if (offset + watchPageSize < available.length) {
      const next = `watch:${type}:${offset + watchPageSize}:${seed}`;
      buttons.push([{ text: 'Ещё варианты', callback_data: genre ? `${next}:${genre.id}` : next }]);
    }
    if (genres.length) {
      buttons.push([{ text: 'По жанру', callback_data: `watch:${type}:genres` }]);
    }
    buttons.push([watchButton], [menuButton]);

    const heading = { movie: 'Фильмы', series: 'Сериалы', anime: 'Аниме' }[type];
    return this.bot.send(
      chatId,
      genre ? heading + ' · ' + genre.title : heading,
      buttons,
      messageId,
    );
  }

  private async showFavorites(chatId: string, page: number, messageId?: number) {
    const account = await this.accounts.byChat(chatId);
    if (!account)
      return this.sendAccountLink(chatId, 'Подключи аккаунт yaneMedia, чтобы открыть избранное.');

    const refs = await this.favorites.listMediaRefs(account.userId);
    if (!refs.length)
      return this.bot.send(chatId, 'В избранном пока ничего нет. Отправь название для поиска.', [
        [menuButton],
      ]);

    const total = Math.ceil(refs.length / favoritesPageSize);
    const currentPage = Math.min(page, total - 1);
    const first = currentPage * favoritesPageSize;
    const result = await this.catalog
      .resolveMediaRefs(refs.slice(first, first + favoritesPageSize))
      .catch((error: unknown) => {
        if (error instanceof ServiceUnavailableException) return null;
        throw error;
      });
    const items = result?.items ?? [];
    const buttons = this.titleRows(items);
    const navigation: BotButton[] = [];
    if (currentPage > 0)
      navigation.push({ text: 'Назад', callback_data: `favorites:${currentPage - 1}` });
    if (currentPage + 1 < total)
      navigation.push({ text: 'Дальше', callback_data: `favorites:${currentPage + 1}` });
    if (navigation.length) buttons.push(navigation);
    buttons.push(
      [{ text: 'Избранное на сайте', url: this.bot.siteUrl('/favorites') }],
      [menuButton],
    );

    const text = [
      total > 1 ? `Моё избранное · ${currentPage + 1}/${total}` : 'Моё избранное',
      items.length ? undefined : 'Не удалось загрузить тайтлы на этой странице.',
    ];
    return this.bot.send(chatId, text.filter(Boolean).join('\n'), buttons, messageId);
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
        ? 'Не удалось загрузить сохранённые тайтлы. Попробуй позже.'
        : 'В аккаунте пока нет незаконченных просмотров.';
    return this.bot.send(chatId, message, [...buttons, [menuButton]]);
  }

  private async sendSettings(userId: string, chatId: string, mode: string, messageId?: number) {
    const choices = { instant: 'Сразу', daily: 'Сводка', off: 'Выключить' };
    const buttons: BotButton[][] = [
      Object.entries(choices).map(([key, label]) => ({
        style: key === mode ? ('primary' as const) : undefined,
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
      'Уведомления yaneMedia\n\nЗаявки в друзья, ответы на комментарии и приглашения приходят сразу в обоих режимах.\n\nСразу — отдельное сообщение о каждом релизе. Сводка — после 20:00 МСК. О фильме напомню за три дня и в день премьеры, о серии — накануне.\n\nВыбери события в настройках профиля.',
      buttons,
      messageId,
    );
  }

  private async handleCallback(chatId: string, id: string, data?: string, messageId?: number) {
    if (data === 'menu') {
      await this.bot.answer(id);
      return this.sendMenu(chatId);
    }
    if (data === 'search') {
      return this.bot.answer(id, 'Напиши название. Например, «Разделение».');
    }
    if (data?.startsWith('card:')) {
      const mediaRef = data.slice(5);
      if (!MEDIA_REF_PATTERN.test(mediaRef))
        return this.bot.answer(id, 'Попробуй найти тайтл заново.');
      await this.bot.answer(id);
      return this.showMediaCard(chatId, mediaRef);
    }
    if (data === 'watch') {
      await this.bot.answer(id);
      return this.bot.send(chatId, 'Что посмотреть?', [
        Object.entries(watchTypes).map(([type, text]) => ({
          text,
          callback_data: `watch:${type}:0`,
        })),
        [menuButton],
      ]);
    }
    const watch =
      /^watch:(movie|series|anime):(genres|\d{1,6})(?::([a-f0-9]{16})(?::([a-f0-9]{12}))?)?$/.exec(
        data ?? '',
      );
    if (watch) {
      await this.bot.answer(id);
      const [, type, page, seed, genreId] = watch;
      return this.suggest(chatId, type as MediaRefType, { page, seed, genreId, messageId });
    }
    const favorites = /^favorites:(\d{1,6})$/.exec(data ?? '');
    if (favorites) {
      await this.bot.answer(id);
      return this.showFavorites(chatId, Number(favorites[1]), messageId);
    }
    if (data === 'continue' || data === 'notifications') {
      await this.bot.answer(id);
      return this.openAccountFeature(chatId, data);
    }
    const account = await this.accounts.byChat(chatId);
    if (!account) return this.bot.answer(id, 'Подключи бота в профиле.');
    const { userId } = account;
    const actionData = data?.slice(0, data.lastIndexOf(':'));
    if (!actionData || this.bot.action(userId, actionData) !== data) {
      return this.bot.answer(id, 'Кнопка устарела. Открой меню заново.');
    }
    const mode = actionData.slice(5);
    if (
      actionData.startsWith('mode:') &&
      (mode === 'instant' || mode === 'daily' || mode === 'off')
    ) {
      await this.accounts.setMode(userId, mode, chatId);
      await this.bot.answer(id, 'Настройка сохранена.');
      if (messageId) await this.sendSettings(userId, chatId, mode, messageId);
      return;
    }
    const action = mediaAction.exec(actionData);
    if (!action) return this.bot.answer(id);
    const [, kind, mediaRef] = action;
    if (kind === 'save') {
      await this.favorites.addMediaRefs(userId, [mediaRef]);
      return this.bot.answer(id, 'Добавлено в избранное.');
    }
    await writeUserMedia(this.database.db, [mediaRef], async (tx, [ref]) => {
      if (kind === 'unmute') {
        await tx
          .delete(telegramBotMutes)
          .where(and(eq(telegramBotMutes.userId, userId), eq(telegramBotMutes.mediaRef, ref)));
        return;
      }
      await tx.execute(sql`
        insert into telegram_bot_mutes (user_id, media_ref)
        select a.user_id, f.media_ref from telegram_bot_accounts a
        join favorites f on f.user_id = a.user_id
        where a.user_id = ${userId} and a.chat_id = ${chatId} and f.media_ref = ${ref}
        on conflict do nothing
      `);
    });
    if (kind === 'mute') {
      return this.bot.answer(id, 'Уведомления об этом тайтле в Telegram отключены.');
    }
    return this.bot.answer(id, 'Уведомления об этом тайтле снова включены.');
  }
}
