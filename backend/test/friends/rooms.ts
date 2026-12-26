import type { INestApplication } from '@nestjs/common';
import { SESSION_COOKIE_NAME } from '../../src/auth/session-cookie';
import { FriendsService } from '../../src/friends/friends.service';

type Account = { id: string; token: string };

export function roomTests(
  app: () => INestApplication,
  [a, b, c]: Account[],
  act: (actor: Account, target: Account, action: string) => Promise<number>,
) {
  let base: string;
  let room: string;
  const movie = { mediaRef: 'imdb:tt1234567', episode: null, control: 'owner' };
  const play = {
    version: 0,
    provider: 'veoveo',
    edition: 'original',
    durationSeconds: 120,
    action: 'play',
    positionSeconds: 12.5,
  };

  async function request(actor: Account, path: string, body?: unknown) {
    return fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        cookie: SESSION_COOKIE_NAME + '=' + actor.token,
        'x-yanemedia-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }
  async function post(actor: Account, action: string, body: unknown = {}, status = 200) {
    const response = await request(actor, room + '/' + action, body);
    expect(response.status).toBe(status);
    if (status === 200) return response.json() as Promise<unknown>;
  }
  async function create(body: object = movie) {
    const response = await request(a, '', { ...body, ownerId: b.id, members: [b.id] });
    expect(response.status).toBe(201);
    const state = (await response.json()) as { id: string };
    room = '/' + state.id;
    expect(state).toMatchObject({ ownerId: a.id, members: [a.id], ...body });
  }
  async function invite(user: Account) {
    expect(await act(a, user, 'request')).toBe(204);
    expect(await act(user, a, 'accept')).toBe(204);
    const { invitationId } = (await post(a, 'invite', { userId: user.id })) as {
      invitationId: string;
    };
    return { invitationId };
  }
  beforeEach(async () => {
    base = (await app().getUrl()) + '/rooms';
    room = '';
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (room) await request(a, room + '/end', {});
  });

  it('sends one notification for a pending invitation even if the owner retries', async () => {
    const events = app().get(FriendsService).notices;
    const received = jest.fn();
    events.on('room', received);
    try {
      await create({ ...movie, title: 'Фильм' });
      const ticket = await invite(b);
      expect(await post(a, 'invite', { userId: b.id })).toMatchObject(ticket);
      expect(received).toHaveBeenCalledTimes(1);
      expect(received).toHaveBeenCalledWith(b.id, a.id, 'invite', 'Фильм', expect.any(Number));
    } finally {
      events.off('room', received);
    }
  });

  it('keeps a stable short code for members without granting access by code', async () => {
    await create();
    const ticket = await invite(b);
    const joined = (await post(b, 'join', ticket)) as { code: string };
    expect(joined.code).toMatch(/^[A-Za-z0-9_-]{8}$/);
    for (const actor of [a, b]) {
      expect(await (await request(actor, '')).json()).toMatchObject({
        rooms: [{ id: room.slice(1), code: joined.code }],
      });
    }
    expect((await request(c, '/' + joined.code + '/reconnect', {})).status).toBe(404);
  });

  it('requires the current room to be confirmed before switching', async () => {
    await create();
    const ticket = await invite(b);
    const own = (await (await request(b, '', movie)).json()) as { id: string };
    try {
      await post(b, 'join', ticket, 409);
      await post(b, 'join', { ...ticket, replaceRoomId: room.slice(1) }, 409);
      await post(b, 'join', { invitationId: b.id, replaceRoomId: own.id }, 404);
      expect((await request(b, '/' + own.id + '/reconnect', {})).status).toBe(200);
      await post(b, 'join', { ...ticket, replaceRoomId: own.id });
      expect((await request(b, '/' + own.id + '/reconnect', {})).status).toBe(404);
      expect((await request(b, '', movie)).status).toBe(409);
      const next = await request(b, '', { ...movie, replaceRoomId: room.slice(1) });
      expect(next.status).toBe(201);
      const { id } = (await next.json()) as { id: string };
      await request(b, '/' + id + '/leave', {});
      await post(b, 'reconnect', {}, 404);
    } finally {
      await request(b, '/' + own.id + '/leave', {});
    }
  });

  it('shares a unique watchlist only for the lifetime of an accepted friendship', async () => {
    const path = '/watchlist/';
    const first = 'work_728476ae-0f78-438e-a323-2f13f60bdfe3';
    const second = 'work_e28476ae-0f78-438e-a323-2f13f60bdfe3';
    const add = { action: 'add', mediaRef: first };
    await act(a, b, 'request');
    expect((await request(a, path + b.id, add)).status).toBe(404);
    await act(b, a, 'accept');
    expect((await request(a, path + b.id, { ...add, mediaRef: movie.mediaRef })).status).toBe(400);
    await Promise.all([request(a, path + b.id, add), request(b, path + a.id, add)]);
    expect(await (await request(b, path + a.id)).json()).toEqual([first]);
    expect((await request(c, path + a.id)).status).toBe(404);
    expect(await (await request(b, path + a.id, { ...add, mediaRef: second })).json()).toEqual([
      second,
      first,
    ]);
    expect(
      await (await request(a, path + b.id, { action: 'remove', mediaRef: second })).json(),
    ).toEqual([first]);
    await act(b, a, 'remove');
    expect((await request(a, path + b.id)).status).toBe(404);
    await act(b, a, 'request');
    await act(a, b, 'accept');
    expect(await (await request(a, path + b.id)).json()).toEqual([]);
    await act(a, b, 'block');
    expect((await request(b, path + a.id, add)).status).toBe(404);
  });

  it('broadcasts only to members and limits reactions separately from chat', async () => {
    await create();
    const body = { emoji: '😂' };
    const notify = jest.spyOn(app().get(FriendsService), 'sendReaction');
    const ticket = await invite(b);
    await post(b, 'reactions', body, 404);
    await post(b, 'join', ticket);
    await post(b, 'reactions', { emoji: 'unknown' }, 400);
    await post(b, 'reactions', body, 204);
    expect(notify.mock.calls).toEqual([a, b].map(({ id }) => [id, room.slice(1), body.emoji]));
    for (const emoji of ['yane-star', 'yane-love', '🍿', '👏', '😱', '😡', '😴', '😎', '🤯'])
      await post(b, 'reactions', { emoji }, 204);
    await post(b, 'reactions', body, 429);
    await post(a, 'reactions', body, 204);
    await post(b, 'chat', { text: 'ok' }, 204);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5001);
    await post(b, 'reactions', body, 204);
    await post(b, 'leave', {}, 204);
    await post(b, 'reactions', body, 404);
    notify.mockClear();
    await post(a, 'reactions', body, 204);
    expect(notify.mock.calls).toEqual([[a.id, room.slice(1), body.emoji]]);
  });

  it('isolates chat by membership and limits each sender independently', async () => {
    await create();
    const ticket = await invite(b);
    const read = (actor: Account) => request(actor, room + '/chat');
    await post(a, 'chat', { text: 'before join' }, 204);
    expect((await read(b)).status).toBe(404);
    await post(b, 'join', ticket);
    expect(await (await read(b)).json()).toEqual([]);
    await post(c, 'chat', { text: 'outside' }, 404);
    expect((await read(c)).status).toBe(404);
    for (const text of ['  ', 'a'.repeat(501), 42]) await post(b, 'chat', { text }, 400);
    await post(b, 'chat', { text: ' hello ', userId: c.id }, 204);
    expect(await (await read(a)).json()).toMatchObject([
      { text: 'before join', mine: true },
      { userId: b.id, text: 'hello', mine: false },
    ]);
    for (let i = 0; i < 4; i++) await post(b, 'chat', { text: String(i) }, 204);
    await post(b, 'chat', { text: 'spam' }, 429);
    await post(a, 'chat', { text: 'ok' }, 204);
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 10001);
    await post(b, 'chat', { text: 'again' }, 204);
    await post(b, 'leave', {}, 204);
    expect((await read(b)).status).toBe(404);
    await post(b, 'chat', { text: 'left' }, 404);
  });

  it.each(['owner', 'all'])('coordinates three viewers with %s control', async (control) => {
    await create({ ...movie, control, episode: { episodeNumber: 1 } });
    await post(b, 'join', await invite(b));
    await post(c, 'join', await invite(c));
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const status = (user: Account, status = 'ready') =>
      post(user, 'status', { generation: 0, status }, 204);
    const state = async () =>
      ((await (await request(a, '')).json()) as { rooms: unknown[] }).rooms[0];
    const mode = (action: string, version: number) => post(a, 'waiting', { action, version }, 204);
    const controller = control === 'all' ? b : a;
    await status(a);
    await status(b, 'ad');
    await status(c, 'loading');
    await post(controller, 'playback', play);
    expect(await state()).toMatchObject({
      wait: false,
      waitingFor: [],
      playback: { playing: true },
    });
    now += 4000;
    await status(a);
    await mode('wait', 1);
    expect(await state()).toMatchObject({
      waitingFor: [b.id, c.id],
      playback: { playing: false, positionSeconds: 16.5 },
    });
    await status(b);
    await status(c);
    now += 1999;
    await status(a);
    expect(await state()).toMatchObject({ playback: { playing: false } });
    now++;
    await status(a);
    expect(await state()).toMatchObject({ playback: { playing: true, version: 3 } });
    await status(c, 'loading');
    now += 3999;
    await status(b);
    expect(await state()).toMatchObject({ playback: { playing: true } });
    now++;
    await status(a);
    await post(b, 'waiting', { action: 'skip', version: 4 }, 403);
    await post(controller, 'waiting', { action: 'pause', version: 4 }, 204);
    await status(c);
    now += 2000;
    await status(a);
    expect(await state()).toMatchObject({ playback: { playing: false, version: 5 } });
    await status(b, 'ad');
    await post(controller, 'playback', { ...play, version: 5 });
    expect(await state()).toMatchObject({ waitingFor: [b.id], playback: { playing: false } });
    await mode('skip', 7);
    now += 10000;
    await status(a);
    await status(b);
    expect(await state()).toMatchObject({ statuses: { [c.id]: 'offline' } });
    now += 4000;
    await status(a);
    await status(b);
    expect(await state()).toMatchObject({ waitingFor: [c.id] });
    await mode('continue', 9);
    expect(await state()).toMatchObject({ playback: { playing: true } });
    await mode('wait', 10);
    now += 30000;
    await status(a);
    await status(b);
    expect(await state()).toMatchObject({
      waitingFor: [],
      playback: { playing: true, version: 12 },
    });
    await post(a, 'playback', {
      ...play,
      version: 12,
      action: 'episode',
      episode: { episodeNumber: 2 },
    });
    await post(c, 'status', { status: 'watching', generation: 0 }, 409);
    expect(await state()).toMatchObject({
      generation: 1,
      waitingFor: [a.id, b.id, c.id],
      playback: { playing: false, positionSeconds: 0 },
    });
    await statusNew(a);
    await statusNew(b);
    now += 2000;
    await post(c, 'leave', {}, 204);
    expect(await state()).toMatchObject({ waitingFor: [], playback: { playing: true } });
    async function statusNew(user: Account) {
      await post(user, 'status', { generation: 1, status: 'ready' }, 204);
    }
  });

  it('requires session, CSRF, valid content and explicit control', async () => {
    expect((await fetch(base, { method: 'POST' })).status).toBe(401);
    expect(
      (
        await fetch(base, {
          method: 'POST',
          headers: { cookie: SESSION_COOKIE_NAME + '=' + a.token },
        })
      ).status,
    ).toBe(403);
    for (const bad of [
      { mediaRef: 'bad' },
      { episode: [] },
      { episode: { episodeNumber: -1 } },
      { control: 'admin' },
      { binding: 'torrent:magnet:?tr=private' },
      { binding: 'ani:https://private' },
    ])
      expect((await request(a, '', { ...movie, ...bad })).status).toBe(400);
    await create({ ...movie, episode: { seasonNumber: 1, episodeNumber: 2 } });
    expect((await request(a, '', movie)).status).toBe(409);
  });

  it('binds one invitation to one friend and hides state and commands from outsiders', async () => {
    await create();
    await post(a, 'invite', { userId: b.id }, 403);
    const ticket = await invite(b);
    expect(await post(a, 'invite', { userId: b.id })).toMatchObject(ticket);
    expect((await request(c, room)).status).toBe(404);
    await post(c, 'join', ticket, 404);
    await post(c, 'playback', play, 404);
    await post(c, 'control', { control: 'all' }, 404);
    for (const action of ['reconnect', 'leave', 'end']) await post(c, action, {}, 404);
    expect(await post(b, 'join', ticket)).toMatchObject({ members: [a.id, b.id] });
    expect(JSON.stringify(await (await request(b, room)).json())).not.toContain(
      ticket.invitationId,
    );
    await post(b, 'leave', {}, 204);
    await post(b, 'join', ticket, 404);
    await post(b, 'reconnect', {}, 404);
    await post(b, 'playback', play, 404);
  });

  it('requires the exact AniLiberty episode and keeps the release across specials and gaps', async () => {
    const binding = 'ani:10308:a2ebd9c9-afba-4f13-92c4-fe931656e945';
    const episode = { seasonNumber: 2, episodeNumber: 1, absoluteEpisodeNumber: 13 };
    await create({ ...movie, binding, episode });
    const start = { ...play, provider: 'aniliberty-streaming', edition: binding };
    await post(a, 'playback', start);
    const next = {
      action: 'episode',
      version: 1,
      episode: { seasonNumber: 0, episodeNumber: 3, absoluteEpisodeNumber: 17 },
    };
    const special = binding.replace('e945', 'e946');
    await post(a, 'playback', { ...next, binding: special.replace('10308', '10309') }, 409);
    await post(a, 'playback', { ...next, binding }, 409);
    expect(await post(a, 'playback', { ...next, binding: special })).toMatchObject({
      binding: special,
      episode: next.episode,
    });
    await post(a, 'playback', { ...start, action: 'timeline', version: 2 }, 409);
    await post(a, 'playback', { ...start, action: 'timeline', version: 2, edition: special });
  });

  it('pins torrent files across participants, rejects stale commands and invalid switches', async () => {
    const hash = 'a'.repeat(40);
    const binding = 'torrent:' + hash + ':2:1000';
    const episode = { seasonNumber: 1, episodeNumber: 1 };
    await create({ ...movie, binding, episode });
    const ticket = await invite(b);
    expect(await request(b, '').then((r) => r.json())).toMatchObject({
      invitations: [{ binding, episode }],
    });
    await post(b, 'join', ticket);
    const start = { ...play, provider: 'torrent', edition: binding };
    await post(b, 'playback', start, 403);
    await post(a, 'playback', play, 409);
    await post(a, 'playback', { ...start, edition: binding + '1' }, 409);
    await post(a, 'playback', start);
    await post(a, 'control', { control: 'all' });
    const next = { version: 1, action: 'episode', episode: { ...episode, episodeNumber: 2 } };
    await post(b, 'playback', next, 409);
    await post(b, 'playback', { ...next, binding: binding.replace(hash, 'b'.repeat(40)) }, 409);
    const file = 'torrent:' + hash + ':3:1000';
    await post(b, 'playback', { ...next, binding: file });
    await post(a, 'playback', { ...start, version: 2 }, 409);
    await post(a, 'playback', { ...start, action: 'timeline', version: 2, edition: file });
    const commands = await Promise.all(
      [a, b].map((actor) =>
        request(actor, room + '/playback', { ...start, version: 3, edition: file, action: 'seek' }),
      ),
    );
    expect(commands.map((r) => r.status).sort()).toEqual([200, 409]);
    await post(a, 'control', { control: 'owner' });
    await post(b, 'playback', { ...start, version: 4, edition: file }, 403);
  });

  it('serializes playback, validates timelines and resets them on episode changes', async () => {
    await create({ ...movie, episode: { seasonNumber: 1, episodeNumber: 1 } });
    await post(b, 'join', await invite(b));
    const next = { version: 1, action: 'episode', episode: { seasonNumber: 2, episodeNumber: 1 } };
    await post(a, 'playback', play);
    await post(b, 'playback', next, 403);
    await post(a, 'control', { control: 'all' });
    await post(b, 'playback', play, 409);
    for (const change of [
      { provider: 'other' },
      { edition: 'cut' },
      { durationSeconds: 124 },
      { positionSeconds: 130 },
    ])
      await post(b, 'playback', { ...play, version: 1, ...change }, 409);
    await post(b, 'playback', { ...next, episode: {} }, 400);
    await post(b, 'playback', next);
    expect(await (await request(a, '')).json()).toMatchObject({
      rooms: [
        {
          episode: next.episode,
          serverTime: expect.any(Number) as number,
          playback: { version: 2, playing: true, positionSeconds: 0 },
        },
      ],
    });
    const bind = { ...play, action: 'timeline', version: 2, durationSeconds: 150 };
    await post(b, 'playback', bind, 409);
    expect(await post(a, 'playback', bind)).toMatchObject({
      playback: {
        version: 3,
        playing: true,
        positionSeconds: 0,
        timeline: { durationSeconds: 150 },
      },
    });
    await post(a, 'playback', { ...bind, version: 3 }, 409);
    await post(b, 'playback', next, 409);
  });

  it('restricts administration to the owner even under shared control', async () => {
    await create();
    await post(b, 'join', await invite(b));
    await post(b, 'control', { control: 'all' }, 403);
    await post(b, 'playback', { ...play, control: 'all', ownerId: b.id }, 403);
    await post(a, 'control', { control: 'all' });
    await post(b, 'end', {}, 403);
    await post(b, 'invite', { userId: c.id }, 403);
    await post(b, 'control', { control: 'owner' }, 403);
    await post(b, 'playback', { ...play, action: 'end' }, 400);
    await post(b, 'playback', play);
    await post(b, 'playback', { ...play, version: 1, action: 'seek', positionSeconds: 47 });
    expect(await post(a, 'reconnect')).toMatchObject({
      playback: { playing: true, positionSeconds: 47 },
    });
    await post(a, 'control', { control: 'owner' });
    await post(b, 'playback', play, 403);
    await post(a, 'playback', { ...play, version: 2, action: 'pause' });
    expect(await post(b, 'reconnect')).toMatchObject({ playback: { playing: false } });
  });

  it('ends immediately and invalidates outstanding invites and commands', async () => {
    await create({ ...movie, control: 'all' });
    await post(b, 'join', await invite(b));
    const ticket = await invite(c);
    await post(a, 'end', {}, 204);
    await post(c, 'join', ticket, 404);
    await post(b, 'playback', play, 404);
    await post(a, 'reconnect', {}, 404);
    expect((await request(b, room)).status).toBe(404);
  });

  it('only the owner renews the deadline and cannot revive an expired room', async () => {
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);
    await create();
    await post(b, 'join', await invite(b));
    now.mockReturnValue(start + 179_999);
    await post(a, 'reconnect');
    now.mockReturnValue(start + 359_998);
    await post(b, 'reconnect');
    now.mockReturnValue(start + 359_999);
    await post(a, 'reconnect', {}, 404);
    expect((await request(b, room)).status).toBe(404);
  });

  it('evicts blocked guests in either direction and prevents readmission', async () => {
    await create({ ...movie, control: 'all' });
    await post(b, 'join', await invite(b));
    await post(c, 'join', await invite(c));
    expect(await act(b, c, 'block')).toBe(204);
    await post(c, 'playback', play, 404);
    await post(a, 'invite', { userId: c.id }, 403);
    expect(await act(b, a, 'block')).toBe(204);
    await post(b, 'reconnect', {}, 404);
    expect(await post(a, 'reconnect')).toMatchObject({ members: [a.id] });
    await post(a, 'leave', {}, 204);
    expect((await request(a, room)).status).toBe(404);
  });

  it('grants a late viewer a grace period and releases the clock on block', async () => {
    await create();
    await post(a, 'status', { generation: 0, status: 'ready' }, 204);
    await post(a, 'waiting', { action: 'wait', version: 0 }, 204);
    await post(a, 'playback', play);
    await post(b, 'join', await invite(b));
    await post(b, 'status', { generation: 0, status: 'loading' }, 204);
    expect(await post(a, 'reconnect')).toMatchObject({ playback: { playing: true } });
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 4000);
    await post(a, 'status', { generation: 0, status: 'watching' }, 204);
    expect(await post(a, 'reconnect')).toMatchObject({ playback: { playing: false } });
    await act(a, b, 'block');
    expect(await post(a, 'reconnect')).toMatchObject({
      members: [a.id],
      playback: { playing: true },
    });
    await post(b, 'status', { generation: 0, status: 'ready' }, 404);
  });

  it('invalidates pending invites even after restoring friendship', async () => {
    await create();
    const ticket = await invite(b);
    await act(a, b, 'remove');
    const next = await invite(b);
    await post(b, 'join', ticket, 404);
    await post(b, 'join', next);
    await act(a, b, 'block');
    expect((await request(b, room)).status).toBe(404);
  });

  it('expires an unused ticket even if the owner keeps the room alive', async () => {
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);
    await create();
    const ticket = await invite(b);
    const link = await post(a, 'link');
    for (let seconds = 50; seconds <= 600; seconds += 50) {
      now.mockReturnValue(start + seconds * 1000);
      await post(a, 'reconnect');
    }
    await post(b, 'join', ticket, 404);
    await post(b, 'join', link, 404);
    expect(await (await request(a, '')).json()).toMatchObject({
      rooms: [{ sent: [], outcomes: { [b.id]: 'expired' } }],
    });
    expect(await (await request(b, '')).json()).toEqual({ rooms: [], invitations: [] });
  });

  it('lists private invitations, declines once and rejects superseded tickets', async () => {
    const episode = { seasonNumber: 2, episodeNumber: 3 };
    await create({ ...movie, episode, title: 'Series' });
    const ticket = await invite(b);
    const list = async (user: Account) => (await request(user, '')).json() as Promise<unknown>;
    expect(await list(c)).toEqual({ rooms: [], invitations: [] });
    expect(await list(b)).toMatchObject({
      rooms: [],
      invitations: [{ ...ticket, episode, title: 'Series', sender: { userId: a.id } }],
    });
    expect(await list(a)).toMatchObject({ rooms: [{ sent: [b.id] }] });
    await post(c, 'decline', ticket, 404);
    await post(b, 'decline', ticket, 204);
    expect(await list(a)).toMatchObject({
      rooms: [{ sent: [], outcomes: { [b.id]: 'declined' } }],
    });
    expect(await list(b)).toMatchObject({ invitations: [] });
    await post(a, 'invite', { userId: b.id });
    await post(b, 'decline', ticket, 404);
    await post(b, 'join', ticket, 404);
  });

  it('restricts reusable links to friends and checks revocation during entry', async () => {
    await create();
    const link = await post(a, 'link');
    await post(c, 'join', link, 403);
    await invite(b);
    await post(b, 'join', link);
    expect(await (await request(b, '')).json()).toMatchObject({
      rooms: [{ owner: false }],
      invitations: [],
    });
    await post(b, 'link', {}, 403);
    await post(b, 'revoke', {}, 403);
    await post(b, 'leave', {}, 204);
    jest.spyOn(app().get(FriendsService), 'canInvite').mockImplementationOnce(async () => {
      await post(a, 'revoke', {}, 204);
      return true;
    });
    await post(b, 'join', link, 404);
    await post(b, 'join', link, 404);
    const next = await post(a, 'link');
    await act(b, a, 'block');
    await post(b, 'join', next, 403);
  });

  it('rechecks access when another friend joins the same link concurrently', async () => {
    await create();
    await invite(b);
    await invite(c);
    const link = await post(a, 'link');
    const check = jest.spyOn(app().get(FriendsService), 'canInvite');
    check.mockImplementationOnce(async () => {
      await post(c, 'join', link);
      return true;
    });
    expect(await post(b, 'join', link)).toMatchObject({ members: [a.id, c.id, b.id] });
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('denies entry if a blocked viewer joins during the block check', async () => {
    await create();
    await invite(b);
    await invite(c);
    await act(b, c, 'block');
    const link = await post(a, 'link');
    jest.spyOn(app().get(FriendsService), 'hasBlockWith').mockImplementationOnce(async () => {
      await post(c, 'join', link);
      return false;
    });
    await post(b, 'join', link, 403);
  });

  it('rechecks closure after asynchronous admission checks', async () => {
    await create();
    const ticket = await invite(b);
    jest.spyOn(app().get(FriendsService), 'canInvite').mockImplementationOnce(async () => {
      await post(a, 'end', {}, 204);
      return true;
    });
    await post(b, 'join', ticket, 404);
  });
}
