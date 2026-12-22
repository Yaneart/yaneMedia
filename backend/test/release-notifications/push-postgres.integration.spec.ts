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
