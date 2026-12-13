import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { ContinueWatchingService } from '../../src/continue-watching/continue-watching.service';
import type { DatabaseService } from '../../src/database/database.service';
import type { FavoritesService } from '../../src/favorites/favorites.service';
import type { MediaService } from '../../src/media/media.service';
import { favorites } from '../../src/favorites/entities/favorite.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { releaseNotifications } from '../../src/release-notifications/release-notification.entity';
import { TelegramBotAccounts } from '../../src/telegram-bot/telegram-bot-accounts';
import { TelegramBotApi } from '../../src/telegram-bot/telegram-bot-api';
import { TelegramBotDelivery } from '../../src/telegram-bot/telegram-bot-delivery';
import { TelegramBotWebhookController } from '../../src/telegram-bot/telegram-bot.controller';
import { TelegramBotService } from '../../src/telegram-bot/telegram-bot.service';
import { users } from '../../src/users/entities/user.entity';

const describeDb = process.env.TELEGRAM_BOT_POSTGRES_TEST === '1' ? describe : describe.skip;

describeDb('Telegram bot with PostgreSQL', () => {
  const secret = 'fixture_secret_for_telegram_webhook';
  const userIds: string[] = [];
  const mediaRef = 'work_' + randomUUID();
  const slug = 'telegram-fixture-' + randomUUID();
  const chatId = '123456789';
  let pool: Pool;
  let db: ReturnType<typeof drizzle>;
  let accounts: TelegramBotAccounts;
  let service: TelegramBotService;
  let delivery: TelegramBotDelivery;
  let api: TelegramBotApi;
  let send: jest.SpyInstance<Promise<void>, Parameters<TelegramBotApi['send']>>;
  let answer: jest.SpyInstance<Promise<void>, Parameters<TelegramBotApi['answer']>>;
  let webhook: TelegramBotWebhookController;
  const searchMedia = jest.fn().mockResolvedValue([{ title: 'Тестовый сериал', slug, mediaRef }]);
  const getSummaryByRef = jest
    .fn()
    .mockResolvedValue({ summary: { title: 'Тестовый сериал', slug } });
  const listEntries = jest
    .fn()
    .mockResolvedValue([{ mediaRef, episode: { seasonNumber: 2, episodeNumber: 3 } }]);
  const addMediaRefs = jest.fn().mockResolvedValue([mediaRef]);

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    db = drizzle(pool);
    const database = { db } as unknown as DatabaseService;
    api = new TelegramBotApi(
      new ConfigService({
        TELEGRAM_BOT_USERNAME: 'yane_test_bot',
        TELEGRAM_BOT_TOKEN: 'fixture',
        TELEGRAM_BOT_SITE_ORIGIN: 'https://example.com',
        TELEGRAM_BOT_WEBHOOK_SECRET: secret,
      }),
    );
    send = jest.spyOn(api, 'send').mockResolvedValue(undefined);
    answer = jest.spyOn(api, 'answer').mockResolvedValue(undefined);
    accounts = new TelegramBotAccounts(database, api);
    service = new TelegramBotService(
      api,
      accounts,
      { searchMedia, getSummaryByRef } as unknown as MediaService,
      { addMediaRefs } as unknown as FavoritesService,
      { listEntries } as unknown as ContinueWatchingService,
      database,
    );
    delivery = new TelegramBotDelivery(database, api);
    webhook = new TelegramBotWebhookController(api, service);
    const suffix = randomUUID().slice(0, 8);
    const rows = await db
      .insert(users)
      .values([
        {
          handle: 'bot_one_' + suffix,
          displayName: 'Bot Test One',
          releaseNotificationsEnabled: true,
        },
        {
          handle: 'bot_two_' + suffix,
          displayName: 'Bot Test Two',
          releaseNotificationsEnabled: true,
        },
      ])
      .returning({ id: users.id });
    userIds.push(...rows.map((row) => row.id));
    await db.insert(mediaWorks).values({ mediaRef, slug, type: 'series' });
  });

  afterAll(async () => {
    try {
      if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
      await db?.delete(mediaWorks).where(eq(mediaWorks.mediaRef, mediaRef));
    } finally {
      await pool?.end();
    }
  });

  it('authenticates webhook, binds each chat once and scopes commands and delivery to the linked member', async () => {
    const [owner, other] = userIds;
    const from = { id: Number(chatId), is_bot: false };
    const chat = { id: from.id, type: 'private' };
    const message = (text: string) => ({ message: { from, chat, text } });
    const callback = (data: string) => ({
      callback_query: { from, message: { chat }, id: 'fixture', data },
    });
    await expect(webhook.webhook('wrong', message('/start'))).rejects.toThrow();
    await webhook.webhook(secret, {
      message: { from, chat: { ...chat, type: 'group' }, text: '/continue' },
    });
    expect(listEntries).not.toHaveBeenCalled();

    const { url } = await accounts.createLink(owner);
    const token = new URL(url).searchParams.get('start')!;
    await webhook.webhook(secret, message('/start ' + token));
    expect(await accounts.settings(owner)).toMatchObject({ connected: true, mode: 'off' });
    expect(await accounts.connect('777777777', token)).toBe(false);
    const otherLink = new URL((await accounts.createLink(other)).url).searchParams.get('start')!;
    expect(await accounts.connect(chatId, otherLink)).toBe(false);

    await webhook.webhook(secret, message('Тестовый сериал'));
    expect(searchMedia).toHaveBeenCalledWith({ title: 'Тестовый сериал', limit: 5 });
    const save = api.action(owner, 'save:' + mediaRef);
    expect(Buffer.byteLength(save)).toBeLessThanOrEqual(64);
    await webhook.webhook(secret, callback(api.action(other, 'save:' + mediaRef)));
    expect(addMediaRefs).not.toHaveBeenCalled();
    await webhook.webhook(secret, callback(save));
    expect(addMediaRefs).toHaveBeenCalledWith(owner, [mediaRef]);
    await webhook.webhook(secret, message('/continue'));
    expect(listEntries).toHaveBeenCalledWith(owner);
    expect(send.mock.lastCall?.[2]?.[0][0]).toMatchObject({
      url: `https://example.com/media/${slug}?episode=3&season=2`,
    });

    await db.insert(favorites).values({ userId: owner, mediaRef });
    await webhook.webhook(secret, callback(api.action(owner, 'mode:instant')));
    const date = sql`(now() at time zone 'Europe/Moscow')::date`;
    const insert = (episode: number) =>
      db.insert(releaseNotifications).values({
        userId: owner,
        mediaRef,
        event: 'episode-tomorrow',
        eventKey: 'fixture-' + episode,
        title: 'Тестовый сериал',
        releaseDate: date,
        season: 2,
        episode,
      });
    await insert(3);
    send.mockClear();
    await delivery['deliver']();
    await delivery['deliver']();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.lastCall?.[2]?.[0][0]).toMatchObject({
      url: `https://example.com/media/${slug}?episode=3&season=2`,
    });

    await webhook.webhook(secret, callback(api.action(owner, 'mute:' + mediaRef)));
    await insert(4);
    await delivery['deliver']();
    expect(send).toHaveBeenCalledTimes(1);
    await webhook.webhook(secret, message('/notifications'));
    expect(send.mock.lastCall?.[2]?.[1][0]).toMatchObject({
      callback_data: api.action(owner, 'unmute:' + mediaRef),
    });
    await webhook.webhook(secret, callback(api.action(owner, 'unmute:' + mediaRef)));
    await delivery['deliver']();
    expect(send.mock.lastCall?.[2]?.[0][0]).toMatchObject({
      url: `https://example.com/media/${slug}?episode=4&season=2`,
    });

    await accounts.setMode(owner, 'daily');
    await insert(5);
    await insert(6);
    const moscowDate = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Moscow',
      dateStyle: 'short',
    }).format(new Date());
    send.mockClear();
    await delivery['deliver'](new Date(moscowDate + 'T19:59:00+03:00'));
    expect(send).not.toHaveBeenCalled();
    const digestTime = new Date(moscowDate + 'T20:01:00+03:00');
    await delivery['deliver'](digestTime);
    await delivery['deliver'](digestTime);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.lastCall?.[1]).toContain('Сводка релизов');
    expect(send.mock.lastCall?.[2]).toHaveLength(2);
    await accounts.disconnect(owner);
    expect(await accounts.settings(owner)).toMatchObject({ connected: false, mode: 'off' });
    expect(await accounts.connect(chatId, otherLink)).toBe(true);
    await webhook.webhook(secret, callback(save));
    expect(addMediaRefs).toHaveBeenCalledTimes(1);
    expect(answer.mock.lastCall?.[1]).toContain('устарела');
  });
});
