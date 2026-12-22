import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import cookieParser from 'cookie-parser';
import { AuthModule } from '../../src/auth/auth.module';
import { AuthRepository } from '../../src/auth/auth.repository';
import { TelegramLoginService } from '../../src/auth/telegram-login.service';
import { verifyPassword } from '../../src/auth/password';
import { generateToken, hashToken } from '../../src/auth/token';
import { DatabaseService } from '../../src/database/database.service';
import { MailService } from '../../src/mail/mail.service';
import { ApiExceptionFilter } from '../../src/platform/http/api-error/api-exception/api-exception.filter';
import { ApiResponseInterceptor } from '../../src/platform/http/api-response/api-response.interceptor';
import type { AppLogger } from '../../src/platform/logging/app-logger';
import { UsersService } from '../../src/users/users.service';
import { itWithRollback } from '../postgres-transaction';

// Opt in against migrated local PostgreSQL.
const describePostgres = process.env.AUTH_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('auth with PostgreSQL', () => {
  let app: INestApplication | undefined;
  let pool: Pool;
  let database: { db: NodePgDatabase };
  const mail = jest.fn<Promise<void>, [string, string]>().mockResolvedValue(undefined);
  const subject = randomUUID();
  const existingEmail = `linked-${randomUUID()}@example.com`;
  const loginEmail = `login-probe-${randomUUID()}@example.com`;
  let url: string;
  let usersService: UsersService;
  let authRepository: AuthRepository;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    database = { db: drizzle(pool) };
    const module = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(DatabaseService)
      .useValue(database)
      .overrideProvider(MailService)
      .useValue({
        ensureConfigured: jest.fn(),
        sendVerificationEmail: mail,
      })
      .compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.use((_request: Request, response: ExpressResponse, next: NextFunction) => {
      response.setHeader('Cache-Control', 'no-store');
      next();
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    app.useGlobalFilters(
      new ApiExceptionFilter({ logUnexpectedError: jest.fn() } as unknown as AppLogger),
    );
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/api/v1/auth`;
    usersService = app.get(UsersService);
    authRepository = app.get(AuthRepository);
  }, 15000);

  afterEach(() => {
    jest.restoreAllMocks();
    database.db = drizzle(pool);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      try {
        // Telegram conflicts and parallel logins use independent transactions.
        await pool?.query('DELETE FROM users WHERE telegram_subject = $1 OR email IN ($2, $3)', [
          subject,
          existingEmail,
          loginEmail,
        ]);
      } finally {
        await pool?.end();
      }
    }
  });

  function register(body: object) {
    return fetch(`${url}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
      body: JSON.stringify(body),
    });
  }

  itWithRollback('hashes passwords and handles both email conflicts', async (db, client) => {
    database.db = db;
    const email = `auth-probe-${randomUUID()}@example.com`;
    const password = '  PaSs e\u0301  ';
    const response = await register({
      displayName: ' Probe ',
      email: ` ${email.toUpperCase()} `,
      password,
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();

    const stored = await usersService.findByEmail(email);
    if (!stored) throw new Error('Registered user was not persisted');
    expect(stored.email).toBe(email);
    expect(stored.displayName).toBe('Probe');
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(stored.passwordHash!, password)).resolves.toBe(true);
    expect(await response.json()).toEqual({
      data: {
        user: {
          displayName: 'Probe',
          email,
          createdAt: stored.createdAt.toISOString(),
        },
      },
    });
    const sessions = await client.query<{ count: string }>(
      'SELECT count(*) FROM sessions WHERE user_id = $1',
      [stored.id],
    );
    expect(sessions.rows[0].count).toBe('0');

    const duplicate = { displayName: 'Another', email: email.toUpperCase(), password };
    const existing = await register(duplicate);
    expect(existing.status).toBe(409);

    // Force a stale lookup so the real unique index decides the conflict.
    jest.spyOn(usersService, 'findByEmail').mockResolvedValueOnce(undefined);
    const raced = await register(duplicate);
    expect(raced.status).toBe(409);
    const conflict: unknown = await raced.json();
    expect(await existing.json()).toEqual(conflict);
    expect(conflict).toEqual({
      error: {
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Этот адрес ещё не подтверждён. Отправьте письмо ещё раз.',
      },
    });
    const count = await client.query<{ count: string }>(
      'SELECT count(*) FROM users WHERE lower(email) = $1',
      [email],
    );
    expect(count.rows[0].count).toBe('1');
  });

  itWithRollback('expires and deletes only the targeted session', async (db, client) => {
    database.db = db;
    const user = await usersService.create({
      displayName: 'Session probe',
      email: `session-probe-${randomUUID()}@example.com`,
      passwordHash: 'unused-in-session-lookup',
    });
    await client.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id]);
    const now = new Date('2026-09-05T10:00:00.000Z');
    const expiresAt = new Date(now.getTime() + 1000);
    const tokenHash = hashToken(randomUUID());
    const otherHash = hashToken(randomUUID());
    await authRepository.create({ tokenHash, userId: user.id, expiresAt });
    await authRepository.create({ tokenHash: otherHash, userId: user.id, expiresAt });
    await authRepository.deleteExpiredByTokenHash(tokenHash, now);

    await expect(authRepository.findUserBySessionHash(tokenHash, now)).resolves.toEqual({
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      createdAt: user.createdAt,
      role: 'user',
      emailVerifiedAt: expect.any(Date) as unknown,
      telegramSubject: null,
      registeredWithTelegram: false,
      sponsorSince: null,
      sponsorUntil: null,
    });
    await expect(
      authRepository.findUserBySessionHash(tokenHash, expiresAt),
    ).resolves.toBeUndefined();

    await authRepository.deleteExpiredByTokenHash(tokenHash, expiresAt);
    // Query at the earlier time to verify physical deletion rather than expiry filtering.
    await expect(authRepository.findUserBySessionHash(tokenHash, now)).resolves.toBeUndefined();
    await expect(authRepository.findUserBySessionHash(otherHash, now)).resolves.toMatchObject({
      id: user.id,
    });
    await authRepository.deleteByTokenHash(otherHash);
    await authRepository.deleteByTokenHash(otherHash);
    await expect(authRepository.findUserBySessionHash(otherHash, now)).resolves.toBeUndefined();
  });

  it('creates and links Telegram identities, and activates added email only for the owner', async () => {
    const config = app!.get(ConfigService);
    config.set('TELEGRAM_CLIENT_ID', '123456');
    config.set('TELEGRAM_CLIENT_SECRET', 'test-secret');
    config.set('TELEGRAM_REDIRECT_URI', `${url}/telegram/callback`);
    const exchange = jest
      .spyOn(app!.get(TelegramLoginService), 'exchange')
      .mockImplementation((code) =>
        Promise.resolve({ subject: code, displayName: 'Telegram user' }),
      );
    const password = 'Example123';
    const email = `telegram-${randomUUID()}@example.com`;
    const post = (path: string, body: object, cookie = '') =>
      fetch(`${url}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1', Cookie: cookie },
        body: JSON.stringify(body),
      });
    const callback = (cookie: string, state: string, code: string) =>
      fetch(`${url}/telegram/callback?${new URLSearchParams({ state, code })}`, {
        redirect: 'manual',
        headers: { Cookie: cookie },
      });
    const start = async (mode: 'login' | 'link', cookie = '') => {
      const response = await post(
        'telegram/start',
        { mode, returnTo: '/movies?x=1#test', intent: 'comment' },
        cookie,
      );
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: { url: string } };
      const authorize = new URL(data.url);
      expect(authorize.origin).toBe('https://oauth.telegram.org');
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorize.searchParams.get('scope')).toBe('openid profile');
      const flowCookie = response.headers.getSetCookie()[0].split(';')[0];
      return {
        cookie: [flowCookie, cookie].filter(Boolean).join('; '),
        state: authorize.searchParams.get('state')!,
      };
    };
    const sessionCookie = (response: Response) =>
      response.headers
        .getSetCookie()
        .find((item) => item.startsWith('yanemedia_session='))!
        .split(';')[0];
    const me = async (cookie: string) => {
      const response = await fetch(`${url}/me`, { headers: { Cookie: cookie } });
      const { data } = (await response.json()) as {
        data: { user: { accountKey: string } | null };
      };
      return data.user;
    };

    try {
      expect((await post('telegram/start', { mode: 'link' })).status).toBe(401);
      const login = await start('login');
      const wrongState = await callback(login.cookie, 'invalid', subject);
      expect(wrongState.headers.get('location')).toContain('telegram=error');
      expect(exchange).not.toHaveBeenCalled();
      const first = await callback(login.cookie, login.state, subject);
      expect(first.status).toBe(303);
      expect(first.headers.get('location')).toContain('/movies?x=1&telegramIntent=comment#test');
      expect(first.headers.get('referrer-policy')).toBe('no-referrer');
      const cookie = sessionCookie(first);
      const user = await me(cookie);
      expect(user).toMatchObject({ email: null, displayName: 'Telegram user' });
      if (!user) throw new Error('Missing Telegram user');
      expect(user.accountKey).toMatch(/^[a-f0-9-]{36}$/);
      const again = await start('login');
      expect(await me(sessionCookie(await callback(again.cookie, again.state, subject)))).toEqual(
        user,
      );

      const existing = await usersService.create({
        displayName: 'Email user',
        email: existingEmail,
        passwordHash: 'unused-password-hash',
      });
      await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [existing.id]);
      const existingToken = generateToken();
      await authRepository.create({
        tokenHash: hashToken(existingToken),
        userId: existing.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const existingCookie = `yanemedia_session=${existingToken}`;
      const conflict = await start('link', existingCookie);
      expect(
        (await callback(conflict.cookie, conflict.state, subject)).headers.get('location'),
      ).toContain('telegram=conflict');
      const otherSubject = randomUUID();
      const linking = await start('link', existingCookie);
      const switched = await callback(
        linking.cookie.replace(existingCookie, cookie),
        linking.state,
        otherSubject,
      );
      expect(switched.headers.get('location')).toContain('telegram=error');
      expect(
        (await callback(linking.cookie, linking.state, otherSubject)).headers.get('location'),
      ).toContain('telegram=linked');
      expect((await usersService.findById(existing.id))?.telegramSubject).toBe(otherSubject);

      expect((await post('email/add', { email: existingEmail, password }, cookie)).status).toBe(
        409,
      );
      expect((await post('email/add', { email, password }, cookie)).status).toBe(200);
      const verificationUrl = new URL(mail.mock.calls.at(-1)![1]);
      expect(verificationUrl.searchParams.get('add')).toBe('1');
      const token = new URLSearchParams(verificationUrl.hash.slice(1)).get('token');
      expect(await usersService.findByEmail(email)).toBeUndefined();
      expect((await post('verify-email', { token })).status).toBe(400);
      expect((await post('email/confirm', { token }, existingCookie)).status).toBe(400);
      expect((await post('email/confirm', { token }, cookie)).status).toBe(200);
      expect((await post('email/confirm', { token }, cookie)).status).toBe(400);
      const emailLogin = await post('login', { email, password });
      expect(emailLogin.status).toBe(200);
      expect(await me(sessionCookie(emailLogin))).toEqual({ ...user, email });
      await pool.query('UPDATE users SET banned_at = now() WHERE id = $1', [user.accountKey]);
      const blocked = await start('login');
      const blockedResponse = await callback(blocked.cookie, blocked.state, subject);
      expect(blockedResponse.headers.get('location')).toContain('telegram=blocked');
      expect(
        blockedResponse.headers
          .getSetCookie()
          .some((item) => item.startsWith('yanemedia_session=')),
      ).toBe(false);
      expect(await me(cookie)).toBeNull();
    } finally {
      exchange.mockRestore();
    }
  });

  it('logs in twice with independent persisted digests and rejects invalid credentials without new sessions', async () => {
    const email = loginEmail;
    const password = '  Example123  ';
    const registered = await register({ displayName: 'Login probe', email, password });
    expect(registered.status).toBe(201);
    const publicResponse: unknown = await registered.json();
    expect(publicResponse).not.toHaveProperty('data.user.id');
    const user = await usersService.findByEmail(email);
    if (!user) throw new Error('Missing registered user');
    await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id]);

    function login(body: object) {
      return fetch(`${url}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body: JSON.stringify(body),
      });
    }

    const startedAt = Date.now();
    const responses = await Promise.all([
      login({ email: ` ${email.toUpperCase()} `, password }),
      login({ email, password }),
    ]);
    const tokens: string[] = [];
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual(publicResponse);
      const cookie = response.headers.get('set-cookie') ?? '';
      const token = /^yanemedia_session=([A-Za-z0-9_-]{43});/.exec(cookie)?.[1];
      if (!token) throw new Error('Missing session cookie');
      tokens.push(token);
      const meResponse = await fetch(`${url}/me`, {
        headers: { Cookie: `yanemedia_session=${token}` },
      });
      expect(meResponse.status).toBe(200);
      expect(await meResponse.json()).toEqual(publicResponse);
      const stored = await pool.query<{ token_hash: string; user_id: string; expires_at: Date }>(
        'SELECT token_hash, user_id, expires_at FROM sessions WHERE token_hash = $1',
        [hashToken(token)],
      );
      expect(stored.rows).toHaveLength(1);
      const session = stored.rows[0];
      expect(session.user_id).toBe(user.id);
      expect(session.expires_at.getTime()).toBeGreaterThanOrEqual(startedAt + 30 * 86400000);
      expect(session.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 86400000);
      expect(cookie).toContain(`; Expires=${session.expires_at.toUTCString()}`);
    }
    expect(new Set(tokens).size).toBe(2);

    for (const body of [
      { email, password: password.trim() },
      { email: `missing-${email}`, password },
    ]) {
      const response = await login(body);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: 'AUTH_REQUIRED', message: 'Неверный email или пароль' },
      });
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    const invalid = await login({ email, password: 'short' });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('set-cookie')).toBeNull();
    const count = await pool.query<{ count: string }>(
      'SELECT count(*) FROM sessions WHERE user_id = $1',
      [user.id],
    );
    expect(count.rows[0].count).toBe('2');
  });
});
