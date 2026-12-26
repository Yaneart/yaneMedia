import { sendNotification } from 'web-push';
jest.mock('web-push', () => ({ sendNotification: jest.fn() }));
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { favorites } from '../../src/favorites/entities/favorite.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import type { FriendsSocket } from '../../src/friends/friends.socket';
import type { ReleasesService } from '../../src/media/releases/releases.service';
import { ReleaseNotificationsScheduler } from '../../src/release-notifications/release-notifications.scheduler';
import { ConflictException, type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AuthRepository } from '../../src/auth/auth.repository';
import { sessions } from '../../src/auth/entities/session.entity';
import { SESSION_COOKIE_NAME } from '../../src/auth/session-cookie';
import { generateToken, hashToken } from '../../src/auth/token';
import { DatabaseService } from '../../src/database/database.service';
import { ExternalArtworkService } from '../../src/media/assets/external-artwork.service';
import { PushNotificationsController } from '../../src/release-notifications/push-notifications.controller';
import { PushNotificationsService } from '../../src/release-notifications/push-notifications.service';
import { users } from '../../src/users/entities/user.entity';

const describePostgres = process.env.PUSH_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('push session ownership', () => {
  let pool: Pool;
  let app: INestApplication;
  let url: string;
  const a = generateToken();
  const b = generateToken();
  const secondA = generateToken();
  const ids: string[] = [];
  const device = {
    endpoint: `https://fcm.googleapis.com/${generateToken()}`,
    auth: 'a'.repeat(22),
    p256dh: 'B'.repeat(87),
  };

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);
    for (const token of [a, b]) {
      const handle = 'push_' + hashToken(token).slice(0, 12);
      const [user] = await db
        .insert(users)
        .values({
          handle,
          displayName: handle,
          email: handle + '@example.com',
          passwordHash: 'unused',
          emailVerifiedAt: new Date(),
          pushNotificationsEnabled: false,
        })
        .returning();
      ids.push(user.id);
      await db.insert(sessions).values(
        (token === a ? [a, secondA] : [b]).map((value) => ({
          userId: user.id,
          tokenHash: hashToken(value),
          expiresAt: new Date(Date.now() + 60000),
        })),
      );
    }
    const module = await Test.createTestingModule({
      controllers: [PushNotificationsController],
      providers: [
        AuthRepository,
        PushNotificationsService,
        { provide: DatabaseService, useValue: { db } },
        {
          provide: ConfigService,
          useValue: { get: () => undefined, getOrThrow: () => 'http://localhost' },
        },
        { provide: ExternalArtworkService, useValue: {} },
      ],
    }).compile();
    const pushes = module.get(PushNotificationsService);
    jest.spyOn(pushes, 'publicKey', 'get').mockReturnValue('test-key');
    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()) + '/push-notifications';
  });

  afterAll(async () => {
    try {
      await app?.close();
      if (ids.length) await drizzle(pool).delete(users).where(inArray(users.id, ids));
    } finally {
      await pool?.end();
    }
  });

  it('queues a premiere once and cancels Push only for the user with a live receipt', async () => {
    const db = drizzle(pool);
    const mediaRef = 'work_' + randomUUID();
    const push = app.get(PushNotificationsService);
    const showNotice = jest.fn((user: string) => Promise.resolve(user === ids[0]));
    const scheduler = new ReleaseNotificationsScheduler(
      app.get(DatabaseService),
      {} as ReleasesService,
      push,
      { showNotice, notify: jest.fn() } as unknown as FriendsSocket,
    );
    const release = {
      type: 'movie' as const,
      title: 'Фильм',
      date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date()),
    };
    try {
      await db.insert(mediaWorks).values({ mediaRef, slug: 'test-' + randomUUID(), type: 'movie' });
      for (const [i, token] of [a, b].entries()) {
        await db.insert(favorites).values({ mediaRef, userId: ids[i] });
        await push.setEnabled(hashToken(token), true);
        await push.subscribe(hashToken(token), { ...device, endpoint: device.endpoint + i });
      }
      await scheduler['recordCheck'](mediaRef, release);
      await scheduler['recordCheck'](mediaRef, release);
      expect(showNotice).toHaveBeenCalledTimes(2);
      const result = await pool.query(
        'select session_hash from push_deliveries d join release_notifications n on n.id=d.notification_id where media_ref=$1',
        [mediaRef],
      );
      expect(result.rows).toEqual([{ session_hash: hashToken(b) }]);
      await pool.query('update push_deliveries set available_at=now() where session_hash=$1', [
        hashToken(b),
      ]);
      await push['deliver']();
      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: device.endpoint + '1' }),
        expect.stringContaining('Сегодня премьера фильма'),
        expect.anything(),
      );
      await push.sendSocial(ids[0], {
        id: randomUUID(),
        title: 'Test',
        body: 'Hello',
        path: '/#notifications',
        ttl: 120,
      });
      expect(sendNotification).toHaveBeenCalledTimes(2);
      expect(sendNotification).toHaveBeenLastCalledWith(
        expect.objectContaining({ endpoint: device.endpoint + '0' }),
        expect.stringContaining('/#notifications'),
        expect.objectContaining({ TTL: 120 }),
      );
    } finally {
      await pool.query('delete from push_subscriptions where session_hash=any($1)', [
        [hashToken(a), hashToken(b)],
      ]);
      await db.update(users).set({ pushNotificationsEnabled: false }).where(inArray(users.id, ids));
      await db.delete(favorites).where(eq(favorites.mediaRef, mediaRef));
      await pool.query('delete from release_notifications where media_ref=$1', [mediaRef]);
      await pool.query('delete from release_notification_checks where media_ref=$1', [mediaRef]);
      await db.delete(mediaWorks).where(eq(mediaWorks.mediaRef, mediaRef));
    }
  });

  function request(token: string, method = 'GET', sessionKey?: string) {
    const put = method === 'PUT';
    return fetch(url + (put ? '/subscription' : '/settings'), {
      method,
      headers: {
        Cookie: SESSION_COOKIE_NAME + '=' + token,
        'X-YaneMedia-CSRF': '1',
        'Content-Type': 'application/json',
      },
      body:
        method === 'GET'
          ? undefined
          : JSON.stringify({ sessionKey, ...(put ? device : { enabled: true }) }),
    });
  }

  async function settings(token: string) {
    const response = await request(token);
    expect(response.status).toBe(200);
    return (await response.json()) as { sessionKey: string; accountKey: string };
  }

  it('rejects cookie changes before PUT or PATCH and leaves B untouched', async () => {
    const { sessionKey, accountKey } = await settings(a);
    expect(sessionKey).not.toBe(hashToken(a));
    expect((await settings(secondA)).accountKey).toBe(accountKey);
    const before = await settings(b);
    for (const method of ['PUT', 'PATCH']) {
      expect((await request(a, method)).status).toBe(400);
      expect((await request(b, method, sessionKey)).status).toBe(409);
      expect((await request(secondA, method, sessionKey)).status).toBe(409);
      expect((await request(a, method, sessionKey)).status).toBe(method === 'PUT' ? 204 : 200);
    }
    expect(await settings(b)).toEqual(before);
    expect(await settings(a)).toMatchObject({ enabled: true, subscribed: true });
  });

  it('rejects a session removed after authentication', async () => {
    const pushes = app.get(PushNotificationsService);
    const missing = hashToken(generateToken());
    await expect(pushes.setEnabled(missing, true)).rejects.toThrow(ConflictException);
    await expect(pushes.subscribe(missing, device)).rejects.toThrow(ConflictException);
  });
});
