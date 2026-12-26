import { FriendsSocket } from '../../src/friends/friends.socket';
import { MediaCommentsRepository } from '../../src/media-comments/media-comments.repository';
import { NotificationDelivery } from '../../src/release-notifications/notification-delivery';
import { ReleaseNotificationsService } from '../../src/release-notifications/release-notifications.service';
import type { PushNotificationsService } from '../../src/release-notifications/push-notifications.service';
import type { TelegramBotApi } from '../../src/telegram-bot/telegram-bot-api';
import { telegramBotAccounts } from '../../src/telegram-bot/telegram-bot.schema';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { eq } from 'drizzle-orm';
import { UsersRepository } from '../../src/users/users.repository';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { inArray } from 'drizzle-orm';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { AuthRepository } from '../../src/auth/auth.repository';
import { sessions } from '../../src/auth/entities/session.entity';
import { SESSION_COOKIE_NAME } from '../../src/auth/session-cookie';
import { generateToken, hashToken } from '../../src/auth/token';
import { DatabaseService } from '../../src/database/database.service';
import { FriendsService } from '../../src/friends/friends.service';
import { users } from '../../src/users/entities/user.entity';
import { roomTests } from './rooms';

// Run against a migrated disposable database with FRIENDS_TEST_DATABASE_URL.
const url = process.env.FRIENDS_TEST_DATABASE_URL;
(url ? describe : describe.skip)('Friends HTTP / PostgreSQL', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let friends: FriendsService;
  let base: string;
  const accounts = Array.from({ length: 3 }, () => ({ id: randomUUID(), token: generateToken() }));
  const [a, b, c] = accounts;
  type Account = { id: string; token: string };

  beforeAll(async () => {
    const { RoomsModule } = jest.requireActual<typeof import('../../src/rooms/rooms.module')>(
      '../../src/rooms/rooms.module',
    );
    const module = await Test.createTestingModule({ imports: [RoomsModule] })
      .overrideProvider(DatabaseService)
      .useValue(new DatabaseService(new ConfigService({ DATABASE_URL: url })))
      .compile();
    db = module.get(DatabaseService);
    friends = module.get(FriendsService);
    app = module.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()) + '/friends';
  });

  beforeEach(async () => {
    await db.db.insert(users).values(
      accounts.map(({ id }) => ({
        id,
        handle: 'wp_' + id.slice(0, 8),
        displayName: 'Test',
        emailVerifiedAt: new Date(),
      })),
    );
    await db.db.insert(sessions).values(
      accounts.map(({ id, token }) => ({
        userId: id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 60000),
      })),
    );
  });
  afterEach(async () => {
    await db.db.delete(users).where(
      inArray(
        users.id,
        accounts.map((u) => u.id),
      ),
    );
  });
  afterAll(async () => {
    await app.close();
  });

  const cookie = (u: Account) => SESSION_COOKIE_NAME + '=' + u.token;
  async function act(actor: Account, target: Account, action: string) {
    const res = await fetch(base + '/' + target.id + '/' + action, {
      method: 'POST',
      headers: { cookie: cookie(actor), 'x-yanemedia-csrf': '1' },
    });
    return res.status;
  }
  describe('Private rooms', () => roomTests(() => app, accounts, act));

  async function list(actor: Account) {
    const res = await fetch(base, { headers: { cookie: cookie(actor) } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { relationships: unknown[] }).relationships;
  }

  it('scopes the directory to the viewer and exposes only public card fields', async () => {
    const handle = (user: Account) => 'wp_' + user.id.slice(0, 8);
    const directory = async (actor: Account, targets: Account[] = []) => {
      const query = targets.length ? '?handles=' + targets.map(handle).join(',') : '';
      const res = await fetch(base + '/directory' + query, { headers: { cookie: cookie(actor) } });
      expect(res.status).toBe(200);
      return res.json() as Promise<unknown>;
    };
    expect((await fetch(base + '/directory')).status).toBe(401);
    expect(
      (await fetch(base + '/directory?handles=*', { headers: { cookie: cookie(a) } })).status,
    ).toBe(400);
    const card = {
      userId: b.id,
      handle: handle(b),
      displayName: 'Test',
      isAdmin: false,
      avatarUrl: null,
    };
    expect(await directory(a, [a, b])).toEqual([{ ...card, status: 'none' }]);
    await act(a, b, 'request');
    expect(await directory(a)).toEqual([{ ...card, status: 'outgoing' }]);
    expect(await directory(b, [a])).toMatchObject([{ status: 'incoming' }]);
    expect(await directory(c)).toEqual([]);
    await act(b, a, 'accept');
    expect(await directory(a)).toEqual([{ ...card, status: 'friends', online: false }]);
    await act(a, b, 'block');
    expect(await directory(a)).toEqual([{ ...card, status: 'blocked' }]);
    expect(await directory(b)).toEqual([]);
    expect(await directory(b, [a])).toMatchObject([{ status: 'unavailable' }]);
  });

  it('requires a session, CSRF and a valid distinct target', async () => {
    expect((await fetch(base)).status).toBe(401);
    expect(
      (
        await fetch(base + '/' + b.id + '/request', {
          method: 'POST',
          headers: { cookie: cookie(a) },
        })
      ).status,
    ).toBe(403);
    expect(await act(a, { ...a, id: a.id.toUpperCase() }, 'request')).toBe(400);
    expect(await act(a, { ...b, id: 'bad' }, 'request')).toBe(400);
    expect(await act(a, { ...b, id: randomUUID() }, 'request')).toBe(404);
    expect(await act(a, b, 'unknown')).toBe(400);
  });
  it('restricts pending actions to the right party and state', async () => {
    expect(await act(a, b, 'request')).toBe(204);
    expect(await list(a)).toEqual([{ userId: b.id, status: 'outgoing' }]);
    expect(await list(b)).toEqual([{ userId: a.id, status: 'incoming' }]);
    expect(await list(c)).toEqual([]);
    expect(await friends.canInvite(a.id, b.id)).toBe(false);
    for (const action of ['accept', 'decline', 'cancel', 'remove']) {
      expect(await act(c, a, action)).toBe(404);
    }
    expect(await act(a, b, 'accept')).toBe(404);
    expect(await act(a, b, 'decline')).toBe(404);
    expect(await act(b, a, 'cancel')).toBe(404);
    expect(await act(b, a, 'remove')).toBe(404);
    expect(await act(a, b, 'cancel')).toBe(204);
    expect(await act(b, a, 'accept')).toBe(404);
    expect(await act(a, b, 'request')).toBe(204);
    expect(await act(b, a, 'decline')).toBe(204);
    expect(await list(a)).toEqual([]);
  });
  it('serializes duplicate and opposite requests', async () => {
    const codes = await Promise.all([
      act(a, b, 'request'),
      act(a, b, 'request'),
      act(b, a, 'request'),
    ]);
    expect(codes.sort()).toEqual([204, 409, 409]);
    const [sender, receiver] =
      ((await list(a)) as { status: string }[])[0].status === 'incoming' ? [b, a] : [a, b];
    expect(await act(receiver, sender, 'accept')).toBe(204);
    expect(await act(receiver, sender, 'accept')).toBe(404);
    expect(await act(sender, receiver, 'cancel')).toBe(404);
    expect(await list(a)).toEqual([{ userId: b.id, status: 'friends' }]);
    expect(await friends.canInvite(b.id, a.id)).toBe(true);
    expect(await act(a, b, 'remove')).toBe(204);
    expect(await list(b)).toEqual([]);
  });
  it('keeps independent blocks and never restores friendship', async () => {
    expect(await act(a, b, 'request')).toBe(204);
    expect(await act(b, a, 'accept')).toBe(204);
    expect(await act(b, a, 'block')).toBe(204);
    expect(await friends.canInvite(a.id, b.id)).toBe(false);
    expect(await friends.canInvite(b.id, a.id)).toBe(false);
    expect(await list(a)).toEqual([]);
    expect(await list(b)).toEqual([{ userId: a.id, status: 'blocked' }]);
    expect(await act(a, b, 'block')).toBe(204);
    expect(await act(a, b, 'unblock')).toBe(204);
    expect(await act(a, b, 'request')).toBe(409);
    expect(await act(b, a, 'request')).toBe(409);
    expect(await act(b, a, 'unblock')).toBe(204);
    expect(await list(b)).toEqual([]);
    expect(await act(a, b, 'request')).toBe(204);
    expect(await act(b, a, 'block')).toBe(204);
    expect(await act(b, a, 'accept')).toBe(404);
  });
  async function post(actor: Account, path: string, body: object) {
    return fetch(base + '/' + path, {
      method: 'POST',
      headers: {
        cookie: cookie(actor),
        'content-type': 'application/json',
        'x-yanemedia-csrf': '1',
      },
      body: JSON.stringify(body),
    });
  }

  it('binds decisions and read receipts to one delivery and recipient', async () => {
    await act(a, b, 'request');
    const [first] = (await friends.inbox(b.id)).items;
    expect(first).toMatchObject({ userId: a.id, read: false, acceptedAt: null });
    expect((await post(c, 'read', { ids: [first.id] })).status).toBe(204);
    expect((await friends.inbox(b.id)).items[0].read).toBe(false);
    await post(b, 'read', { ids: [first.id] });
    expect((await friends.inbox(b.id)).items[0].read).toBe(true);
    await act(a, b, 'cancel');
    expect((await friends.inbox(b.id)).items).toEqual([]);
    await act(a, b, 'request');
    expect(await act(b, a, 'accept?notificationId=' + first.id)).toBe(404);
    const [next] = (await friends.inbox(b.id)).items;
    const accept = 'accept?notificationId=' + next.id;
    expect(await act(b, a, accept)).toBe(204);
    expect(await act(b, a, accept)).toBe(404);
    expect((await friends.inbox(b.id)).items).toEqual([]);
    const [accepted] = (await friends.inbox(a.id)).items;
    expect(accepted.acceptedAt).toBeInstanceOf(Date);
    expect(accepted.id).not.toBe(next.id);
    await act(b, a, 'block');
    expect((await friends.inbox(a.id)).items).toEqual([]);
  });

  const connect = (
    account: Account,
    origin = app.get(ConfigService).getOrThrow<string>('FRONTEND_ORIGIN'),
  ) =>
    new WebSocket(base.replace('http', 'ws').replace('/friends', '/api/v1/friends/live'), {
      origin,
      headers: { cookie: cookie(account) },
    });

  it('routes new events to one visible tab or Push, and independently to the linked bot', async () => {
    const tab = connect(b),
      other = connect(b);
    await Promise.all([tab, other].map((socket) => once(socket, 'open')));
    const comments = new MediaCommentsRepository(db);
    const settings = new ReleaseNotificationsService(db);
    const send = jest.fn(),
      sendSocial = jest.fn<void, [string, { path: string; body: string }]>();
    const delivery = new NotificationDelivery(
      db,
      friends,
      comments,
      app.get(FriendsSocket),
      { sendSocial } as unknown as PushNotificationsService,
      { enabled: true, send, siteUrl: (path: string) => path } as unknown as TelegramBotApi,
    );
    const mediaRef = 'work_' + randomUUID();
    const notices: string[] = [];
    const background: string[] = [];
    tab.on('message', (data) => {
      if (!Buffer.isBuffer(data) || !data.toString().startsWith('notice:')) return;
      const notice = JSON.parse(data.toString().slice(7)) as { id: string; title: string };
      notices.push(notice.title);
      tab.send('received:' + notice.id);
    });
    other.on('message', (data) => {
      if (Buffer.isBuffer(data) && data.toString().startsWith('notice:'))
        background.push(data.toString());
    });
    delivery.onModuleInit();
    try {
      await db.db
        .insert(telegramBotAccounts)
        .values({ userId: b.id, chatId: '12345678', mode: 'daily' });
      await db.db
        .insert(mediaWorks)
        .values({ mediaRef, slug: 'notice-' + randomUUID(), type: 'movie' });
      other.send('visible');
      tab.send('focused');
      const waitUntil = async (done: () => boolean) => {
        for (let i = 0; i < 100 && !done(); i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        expect(done()).toBe(true);
      };
      expect(await act(a, b, 'request')).toBe(204);
      await waitUntil(() => notices.length === 1);
      expect(notices).toEqual(['Заявка в друзья']);
      expect(background).toEqual([]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(sendSocial).not.toHaveBeenCalled();
      tab.send('hidden');
      other.send('hidden');
      await act(b, a, 'accept');
      await waitUntil(() => sendSocial.mock.calls.length === 1);
      expect(sendSocial).toHaveBeenCalledWith(
        a.id,
        expect.objectContaining({ title: 'Заявка в друзья принята' }),
      );
      await settings.setChannel(b.id, 'reply.telegram', false);
      const root = await comments.create(mediaRef, b.id, 'Root');
      await comments.create(mediaRef, b.id, 'Self', root!.commentId);
      const reply = await comments.create(mediaRef, a.id, 'Hello', root!.commentId);
      await waitUntil(() => sendSocial.mock.calls.length === 2);
      const [recipient, payload] = sendSocial.mock.calls[1];
      expect(recipient).toBe(b.id);
      expect(payload.path).toContain('#comment-' + reply!.commentId);
      expect(payload.body).toContain('Hello');
      expect(send).toHaveBeenCalledTimes(1);
      expect((await comments.replies(b.id)).count).toBe(1);
    } finally {
      delivery.onModuleDestroy();
      tab.close();
      other.close();
      await db.db.delete(mediaWorks).where(eq(mediaWorks.mediaRef, mediaRef));
    }
  });

  it('rejects invalid origin and absent sessions', async () => {
    await expect(once(connect(a, 'https://other.example'), 'open')).rejects.toThrow('403');
    await expect(once(connect({ ...a, token: generateToken() }), 'open')).rejects.toThrow('401');
  });

  it('limits presence to friends, respects privacy and revokes all tabs of the logged out session', async () => {
    const tab = connect(a),
      other = connect(a),
      viewer = connect(b);
    await Promise.all([tab, other, viewer].map((socket) => once(socket, 'open')));
    try {
      const changed = once(viewer, 'message');
      await act(a, b, 'request');
      await changed;
      expect((await friends.directory(b.id))[0]).not.toHaveProperty('online');
      await act(b, a, 'accept');
      expect((await friends.directory(b.id))[0].online).toBe(true);
      const closed = once(tab, 'close');
      tab.close();
      await closed;
      expect((await friends.directory(b.id))[0].online).toBe(true);
      expect((await post(a, 'visibility', { visible: false })).status).toBe(204);
      expect((await friends.directory(b.id))[0]).not.toHaveProperty('online');
      await post(a, 'visibility', { visible: true });
      expect((await friends.directory(b.id))[0].online).toBe(true);
      const revoked = once(other, 'close');
      await app.get(AuthRepository).deleteByTokenHash(hashToken(a.token));
      expect((await revoked)[0]).toBe(4001);
      expect((await friends.directory(b.id))[0].online).toBe(false);
    } finally {
      for (const socket of [tab, other, viewer]) socket.terminate();
      await app.get(AuthRepository).deleteByTokenHash(hashToken(b.token));
    }
  });

  it('shares online and watching by default for new accounts and preserves Telegram opt-outs', async () => {
    const auth = new AuthRepository(db);
    const subject = randomUUID();
    const ids: string[] = [];
    try {
      const emailUser = await new UsersRepository(db).create({
        email: subject + '@example.com',
        passwordHash: 'test',
        displayName: 'Test',
      });
      ids.push(emailUser.id);
      const telegram = await auth.findOrCreateTelegramUser(subject, 'Test');
      ids.push(telegram.id);
      for (const id of ids) {
        expect(await friends.inbox(id)).toMatchObject({ visible: true, shareWatching: true });
      }
      await friends.shareWatching(telegram.id, false);
      const returning = await auth.findOrCreateTelegramUser(subject, 'Test');
      expect(await friends.inbox(returning.id)).toMatchObject({
        visible: true,
        shareWatching: false,
      });
    } finally {
      await db.db.delete(users).where(inArray(users.id, ids));
    }
  });

  it('shares a live title only with accepted friends independently of online visibility', async () => {
    await act(a, b, 'request');
    await act(b, a, 'accept');
    await post(a, 'visibility', { visible: false });
    expect((await friends.inbox(a.id)).shareWatching).toBe(false);
    const tab = connect(a),
      viewer = connect(b);
    await Promise.all([tab, viewer].map((socket) => once(socket, 'open')));
    const change = async (message: string) => {
      const refreshed = once(viewer, 'message');
      tab.send('watching:' + message);
      await refreshed;
      return (await friends.directory(b.id))[0];
    };
    const enable = async () => {
      const refreshed = once(viewer, 'message');
      expect((await post(a, 'watching', { visible: true })).status).toBe(204);
      await refreshed;
    };
    try {
      await enable();
      const row = await change('Film');
      expect(row.watching).toBe('Film');
      expect(row).not.toHaveProperty('online');
      expect(
        (await friends.directory(c.id, ['wp_' + a.id.slice(0, 8)]))[0].watching,
      ).toBeUndefined();
      expect((await change('')).watching).toBeUndefined();
      await change('Again');
      const hidden = once(viewer, 'message');
      await post(a, 'watching', { visible: false });
      await hidden;
      expect((await friends.directory(b.id))[0].watching).toBeUndefined();
      await enable();
      expect((await friends.directory(b.id))[0].watching).toBeUndefined();
      await change('Next');
      const disconnected = once(viewer, 'message');
      tab.close();
      await disconnected;
      expect((await friends.directory(b.id))[0].watching).toBeUndefined();
      const replacement = connect(a);
      await once(replacement, 'open');
      const resumed = once(viewer, 'message');
      replacement.send('watching:Next');
      await resumed;
      const blocked = once(viewer, 'message');
      await act(a, b, 'block');
      await blocked;
      replacement.terminate();
      expect(await friends.directory(b.id)).toEqual([]);
    } finally {
      tab.terminate();
      viewer.terminate();
    }
  });

  it('requires fresh consent for solo and existing room watch requests', async () => {
    for (const [u, v] of [
      [a, b],
      [a, c],
      [b, c],
    ]) {
      await act(u, v, 'request');
      await act(v, u, 'accept');
    }
    const tab = connect(a),
      viewer = connect(b);
    await Promise.all([tab, viewer].map((ws) => once(ws, 'open')));
    const rooms = async (user: Account) =>
      (
        await fetch(base.replace('/friends', '/rooms'), { headers: { cookie: cookie(user) } })
      ).json() as Promise<{
        rooms: { id: string; members: unknown[]; playback: unknown }[];
        requests?: { id: string }[];
        invitations: { id: string; invitationId: string }[];
      }>;
    const send = async (user: Account, path: string, body: object = {}) =>
      (await post(user, '../rooms/' + path, body)).status;
    async function watch(target: string, ws = tab, actor = a) {
      const pong = once(ws, 'pong');
      ws.send('watching:Film\n' + target);
      ws.ping();
      await pong;
      return (await friends.directory(c.id)).find((p) => p.userId === actor.id)?.watchId;
    }
    try {
      await post(a, 'watching', { visible: true });
      const watchId = await watch(
        '\n' + JSON.stringify({ mediaRef: 'imdb:tt1234567', title: 'Film', episode: null }),
      );
      const ask = () => send(b, 'requests', { userId: a.id, watchId });
      const pending = async () => 'requests/' + (await rooms(a)).requests![0].id;
      expect(await ask()).toBe(204);
      expect(await ask()).toBe(409);
      expect((await rooms(b)).invitations).toEqual([]);
      const first = await pending();
      expect(await send(c, first + '/approve')).toBe(404);
      expect(await send(a, first + '/reject')).toBe(204);
      expect(await send(a, first + '/approve')).toBe(404);
      expect(await ask()).toBe(204);
      const expired = await pending();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000);
      try {
        expect((await rooms(a)).requests).toBeUndefined();
      } finally {
        clock.mockRestore();
      }
      expect(await send(a, expired + '/approve')).toBe(404);
      expect((await rooms(a)).rooms).toEqual([]);
      expect(await ask()).toBe(204);
      const solo = await pending();
      expect(await send(a, solo + '/approve')).toBe(204);
      expect(await send(a, solo + '/approve')).toBe(404);
      const [ticket] = (await rooms(b)).invitations;
      expect(await send(b, ticket.id + '/join', { invitationId: ticket.invitationId })).toBe(200);
      const [before] = (await rooms(a)).rooms;
      await watch(ticket.id + '\n');
      await post(b, 'watching', { visible: true });
      const active = await watch(ticket.id + '\n', viewer, b);
      expect(await ask()).toBe(404);
      const guest = () => send(c, 'requests', { userId: b.id, watchId: active });
      expect(await guest()).toBe(204);
      expect((await rooms(b)).requests).toBeUndefined();
      expect(await send(b, (await pending()) + '/approve')).toBe(404);
      expect(await send(c, ticket.id + '/join', { invitationId: randomUUID() })).toBe(404);
      expect(await send(a, (await pending()) + '/reject')).toBe(204);
      expect((await rooms(a)).rooms[0].playback).toEqual(before.playback);
      expect(await guest()).toBe(204);
      expect(await send(a, (await pending()) + '/approve')).toBe(204);
      expect((await rooms(c)).invitations[0].id).toBe(ticket.id);
      expect((await rooms(a)).rooms[0].members).toHaveLength(2);
      const [invite] = (await rooms(c)).invitations;
      expect(await send(c, ticket.id + '/decline', { invitationId: invite.invitationId })).toBe(
        204,
      );
      expect(await guest()).toBe(204);
      const withdrawn = await pending();
      await post(b, 'watching', { visible: false });
      expect(await send(a, withdrawn + '/approve')).toBe(404);
      expect((await rooms(c)).invitations).toEqual([]);
      expect((await rooms(a)).rooms[0].playback).toEqual(before.playback);
      await send(a, ticket.id + '/leave');
    } finally {
      tab.terminate();
      viewer.terminate();
    }
  });

  it('cannot race a block with a request', async () => {
    const [, block] = await Promise.all([act(a, b, 'request'), act(b, a, 'block')]);
    expect(block).toBe(204);
    expect(await list(a)).toEqual([]);
    expect(await act(b, a, 'accept')).toBe(404);
    expect(await act(a, b, 'request')).toBe(409);
  });
});
