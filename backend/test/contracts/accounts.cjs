const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
module.exports = async ({
  db,
  child,
  call,
  devices,
  session,
  trace,
  pilot,
  http,
  base,
  proxy,
  origin,
}) => {
  const owners = {};
  for (const device of ['a', 'b', 'c']) {
    devices[device] = {};
    const token = generateToken();
    devices[device][session] = token;
    const user = (
      await db.query(
        'insert into users(handle,display_name,role,email,email_verified_at) values($1,$1,$2,$3,now()) returning id',
        ['pilot_' + device, device === 'a' ? 'admin' : 'user', device + '@example.org'],
      )
    ).rows[0].id;
    owners[device] = user;
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), user],
    );
  }
  const { a, b } = owners;
  const { Agent } = require('undici');
  const dispatcher = new Agent({ localAddress: '127.0.0.4' });
  const other = { dispatcher };
  const row = async (sql, params = [b]) => (await db.query(sql, params)).rows[0];
  const admin = (status, action, opts = {}) =>
    call('a', status, action, {
      ...(status === 409 ? { code: 'RESOURCE_CONFLICT' } : {}),
      ...opts,
    });
  const request =
    (field, value, reason = ' Reason ') =>
    () =>
      web.requestProfileChange({ field, value, reason });
  const user = () => web.getAdminUser(b);
  const logs =
    (n = 0) =>
    () =>
      web.getModerationEvents(n, undefined, b);
  const queue = () => web.getAdminProfileChangeRequests(0);
  const decision = '  test  \r\n  reason  ';
  const post =
    (days, id = b) =>
    () =>
      web.setAdminPostingRestriction(id, days, decision);
  const ban =
    (on, days, id = b) =>
    () =>
      web.setAdminAccountBan(id, on, decision, days);
  const sponsor = (term) => () => web.setAdminSponsorship(b, term, decision);
  const field =
    (key, id = b) =>
    () =>
      web.removeAdminProfileField(id, key, decision);
  const identity =
    (action, params = {}, id = b) =>
    () =>
      web.decideProfileIdentity(id, { field: 'handle', action, ...params }, decision);
  const mine = web.getProfileChangeRequests;
  const days = (value, count, from = Date.now()) =>
    assert(Math.abs(Date.parse(value) - from - count * 86400000) < 5000);
  const conflict = { code: 'RESOURCE_CONFLICT' };
  const saved = async () =>
    row('select count(*)::int n from moderation_events where subject_user_id=$1');
  const unchanged = async (action) => {
    const before = await saved();
    await admin(204, action, { denied: true });
    assert.deepEqual(await saved(), before);
  };
  const get = (path) => () => web.apiRequest(path, { credentials: 'include' });
  try {
    for (const fn of [
      user,
      logs(),
      queue,
      () => web.searchAdminUsers('pilot'),
      post(1),
      ban(true),
      sponsor(30),
      field('bio'),
      identity('unlimited'),
    ]) {
      await call('guest', 401, fn);
      await call('b', 403, fn);
    }
    for (const fn of [post(1), ban(true), sponsor(30), field('bio'), identity('unlimited')]) {
      await admin(403, fn, { noCsrf: true });
      await admin(403, fn, { cross: true });
    }
    const change = request('handle', ' New_Name ');
    await call('guest', 401, mine);
    await call('guest', 401, change);
    await call('b', 403, change, { noCsrf: true });
    for (const fn of [
      logs(-1),
      () => web.getAdminUser('bad'),
      () => web.getAdminProfileChangeRequests(100001),
      get('/admin/users?email=x'),
      post(91),
      () => web.setAdminPostingRestriction(b, 2, 'a'.repeat(1000) + '\uFE0F'),
      ban(true, 2),
      sponsor('30'),
      field('email'),
      identity('grant', { attempts: 4 }),
      identity('edit', { value: 'admin' }),
      identity('edit', { field: 'displayName', value: 'bad\0value' }),
      identity('reject'),
      identity('grant', { attempts: 1, value: 'bad' }),
      identity('edit', { value: 'foo', extra: 1 }),
    ])
      await admin(400, fn);
    for (const fn of [post(1, a), ban(true, 1, a), field('bio', a), identity('unlimited', {}, a)])
      await admin(409, fn);
    const missing = '00000000-0000-4000-8000-000000000099';
    for (const fn of [() => web.getAdminUser(missing), post(1, missing)])
      await admin(404, fn, { code: 'RESOURCE_NOT_FOUND' });
    for (const q of ['@pilot_b', 'pilot', 'pi', '@p', ''])
      await admin(200, () => web.searchAdminUsers(q));
    await admin(200, user);
    await call('b', 409, change, conflict);
    await db.query(
      'update users set handle_changes=handle_change_limit,display_name_changes=display_name_change_limit where id=$1',
      [b],
    );
    await call('b', 400, request('handle', 'foo', 'bad\0text'));
    await call('b', 400, request('displayName', 'bad\0text'));
    await call('b', 204, change);
    await call('b', 409, change, conflict);
    await call('b', 429, change);
    const name = request('displayName', '  New  Name ');
    await call('b', 400, request('displayName', 'a'.repeat(50) + '\uFE0E'), other);
    await call('b', 400, request('displayName', 'New', 'a'.repeat(1000) + '\uFE0F'), other);
    await call('b', 204, name, other);
    const open = await call('b', 200, mine);
    const requestId = open.find((r) => r.field === 'handle').id;
    assert.equal(open.length, 2);
    assert.equal((await admin(200, queue)).items.length, 2);
    assert.equal((await admin(200, user)).profileChangeRequests.length, 2);
    assert.deepEqual(await call('c', 200, mine), []);
    await admin(409, identity('reject', { requestId }, owners.c));
    await admin(409, identity('reject', { requestId, field: 'displayName' }));
    await admin(409, identity('edit', { requestId, value: 'pilot_c' }), { code: 'HANDLE_TAKEN' });
    await admin(204, identity('edit', { requestId, value: ' NEW_NAME ' }));
    await admin(409, identity('edit', { requestId, value: 'another' }));
    await admin(
      204,
      identity('reject', {
        requestId: open.find((r) => r.field === 'displayName').id,
        field: 'displayName',
      }),
    );
    await call('b', 200, mine);
    await admin(204, identity('grant', { attempts: 2 }));
    assert.equal((await admin(200, user)).remainingChanges.handle, 2);
    await admin(204, identity('grant', { attempts: 2 }));
    assert.equal((await admin(200, user)).remainingChanges.handle, 4);
    await call('b', 204, name, other);
    await admin(204, identity('unlimited'));
    assert.equal((await admin(200, queue)).items.length, 0);
    await admin(409, identity('grant', { attempts: 1 }));
    await admin(204, identity('edit', { field: 'displayName', value: ' New   Name ' }));
    await call('b', 200, mine);
    await admin(204, post(7));
    days((await admin(200, user)).postingRestrictedUntil, 7);
    const publish = () => web.createMediaComment(work(1), 'Account test');
    await call('b', 403, publish, { code: 'POSTING_RESTRICTED' });
    await db.query(
      "update users set posting_restricted_until=now()-interval '1 second' where id=$1",
      [b],
    );
    await unchanged(post(0));
    await call('b', 201, publish);
    await admin(204, post(1));
    await admin(204, post(0));
    await unchanged(post(0));
    await db.query(
      "insert into playback_ad_settings(id,enabled,video_urls,preroll_enabled,midroll_enabled,skip_after_seconds,midroll_interval_minutes) values(1,true,array['https://example.org/ad.mp4'],true,true,5,10) on conflict(id) do update set enabled=true,video_urls=excluded.video_urls",
    );
    const ads = () => call('b', 200, get('/playback/ads'), { owner: 'nest' });
    assert((await ads()).videoUrls.length);
    await admin(204, sponsor(30));
    const until = (await admin(200, user)).sponsorship.until;
    days(until, 30);
    assert.equal(await ads(), null);
    await admin(204, sponsor(90));
    days((await admin(200, user)).sponsorship.until, 90, Date.parse(until));
    await db.query(
      "update users set sponsor_since=now()-interval '2 days',sponsor_until=now()-interval '1 day' where id=$1",
      [b],
    );
    assert.equal((await admin(200, user)).sponsorship, null);
    assert((await ads()).videoUrls.length);
    await admin(204, sponsor('permanent'));
    await unchanged(sponsor('permanent'));
    await admin(409, sponsor(30));
    await db.query("update users set avatar_frame='gold' where id=$1", [b]);
    await admin(204, sponsor('remove'));
    await unchanged(sponsor('remove'));
    assert.equal((await row('select avatar_frame from users where id=$1')).avatar_frame, null);
    const asset = await row(
      "insert into profile_assets values(gen_random_uuid(),'test','image/webp',512,512,12,repeat('a',64),now()) returning id",
      [],
    );
    await db.query("update users set bio='text',avatar_asset_id=$2 where id=$1", [b, asset.id]);
    await admin(200, user);
    for (const f of ['bio', 'avatar', 'displayName']) {
      await admin(204, field(f));
      await unchanged(field(f));
    }
    await admin(204, field('handle'));
    assert.match((await admin(200, user)).handle, /^u_[0-9a-hjkmnp-tv-z]{26}$/);
    const inbox = await call('b', 200, web.getModerationInbox);
    assert(
      inbox.events.length &&
        inbox.events.every((e) => !('administrator' in e) && !e.action.startsWith('sponsor_')),
    );
    const token = generateToken();
    devices.d = { [session]: token };
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), b],
    );
    const sessions = async () =>
      (await row('select count(*)::int n from sessions where user_id=$1')).n;
    for (const d of ['b', 'd']) assert((await call(d, 200, web.me)).user);
    await db.query(
      "alter table moderation_events add constraint fixture_failure check(action<>'account_ban')",
    );
    await admin(500, ban(true, 3));
    assert.equal(await sessions(), 2);
    await db.query('alter table moderation_events drop constraint fixture_failure');
    const roomResponse = await http((pilot ? proxy : base) + '/rooms', {
      method: 'POST',
      headers: {
        origin,
        cookie: session + '=' + devices.b[session],
        'X-YaneMedia-CSRF': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ control: 'owner', episode: null, mediaRef: 'tmdb:1' }),
    });
    assert.equal(roomResponse.status, 201);
    const room = (await roomResponse.json()).data.id;
    const { WebSocket } = require('ws');
    const { once } = require('node:events');
    const sockets = ['b', 'd', 'c'].map(
      (d) =>
        new WebSocket((pilot ? proxy : base).replace('http:', 'ws:') + '/friends/live', {
          origin,
          headers: { Cookie: session + '=' + devices[d][session] },
        }),
    );
    try {
      await Promise.all(
        sockets.map((ws) => once(ws, 'open', { signal: AbortSignal.timeout(3000) })),
      );
      const voice = [];
      sockets[0].on('message', (bytes) => {
        const event = JSON.parse(bytes.toString());
        if (event.room === room) voice.push(event.type);
      });
      sockets[0].send(JSON.stringify({ room, type: 'join' }));
      await once(sockets[0], 'message', { signal: AbortSignal.timeout(3000) });
      assert.deepEqual(voice, ['ready']);
      // Session cleanup can remove the voice owner's hash before the ban.
      await db.query(
        "update sessions set expires_at=now()-interval '1 second' where token_hash=$1",
        [hashToken(devices.b[session])],
      );
      assert.equal((await call('b', 200, web.me)).user, null);
      assert.equal(await sessions(), 1);
      const closed = sockets
        .slice(0, 2)
        .map((ws) => once(ws, 'close', { signal: AbortSignal.timeout(3000) }));
      await admin(204, ban(true, 3));
      if (!pilot) child.send('heartbeat');
      for (const [code] of await Promise.all(closed)) assert.equal(code, 4001);
      assert.deepEqual(voice, ['ready', 'ended']);
      assert.equal(sockets[2].readyState, WebSocket.OPEN);
    } finally {
      for (const ws of sockets) ws.terminate();
    }
    assert.equal(await sessions(), 0);
    const banned = await admin(200, user);
    days(banned.bannedUntil, 3, Date.parse(banned.bannedAt));
    for (const d of ['b', 'd']) {
      await call(d, 401, mine);
      assert.equal((await call(d, 200, web.me)).user, null);
    }
    await db.query(
      "update users set banned_at=now()-interval '2 days',banned_until=now()-interval '1 day' where id=$1",
      [b],
    );
    await unchanged(ban(false));
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), b],
    );
    await call('d', 200, mine);
    await call('b', 401, mine);
    await admin(204, ban(true));
    assert.equal(await sessions(), 0);
    await unchanged(ban(true));
    await admin(204, ban(false));
    await unchanged(ban(false));
    for (const d of ['b', 'd']) await call(d, 401, mine);
    await call('c', 200, mine);
    await db.query(
      `insert into moderation_events(action,entity_id,decision)
    select 'comment_hide',comment_id,'legacy' from media_comments where user_id=$1`,
      [b],
    );
    const events = await admin(200, logs());
    assert.equal(events.items[0].decision, 'legacy');
    assert.equal(events.nextOffset, 20);
    assert((await admin(200, logs(20))).items.length);
    await admin(200, () => web.getModerationEvents(0, undefined, owners.c));
    // Preserve the wire representation that JSON.stringify normally shortens.
    const raw = (path, body) => () =>
      web.apiRequest('/admin/users/' + b + '/' + path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body,
      });
    await admin(204, raw('account-ban', '{"banned":false,"days":3.0,"decision":"test"}'));
    await admin(204, raw('sponsorship', '{"term":3e1,"decision":"test"}'));
    await admin(
      409,
      raw(
        'profile-identity',
        '{"field":"handle","action":"grant","attempts":2.0,"decision":"test"}',
      ),
    );
    await admin(400, raw('account-ban', '{"banned":true,"days":3.1,"decision":"test"}'));
    // Both deadlines pass while the administrator is waiting on an unchanged row.
    const { waiting } = require('./mixed.cjs');
    for (const restore of [post(0), ban(false)]) {
      await db.query(
        "update users set posting_restricted_until=now()+interval '1 second',banned_at=now(),banned_until=now()+interval '1 second' where id=$1",
        [b],
      );
      await db.query('begin');
      await db.query('select id from users where id=$1 for update', [b]);
      let failure;
      const pending = unchanged(restore).catch((e) => e);
      try {
        await waiting(db, db.processID, 'account');
        assert(
          (await row('select banned_until>clock_timestamp() active from users where id=$1')).active,
        );
        await db.query('select pg_sleep(1.05)');
      } finally {
        await db.query('rollback');
        failure = await pending;
      }
      if (failure) throw failure;
    }
    for (let i = 0; i < 30; i++) await admin(204, post(0), other);
    await admin(429, post(0), other);
    await races(
      db,
      owners.c,
      http,
      base,
      pilot ? proxy : base,
      origin,
      session + '=' + devices.a[session],
    );
  } finally {
    await dispatcher.close();
  }
  const ids = new Map(Object.entries(owners).map(([k, v]) => [v, 'owner_' + k]));
  return JSON.parse(
    JSON.stringify(trace)
      .replace(/u_[0-9a-hjkmnp-tv-z]{26}/g, 'u_random')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'date')
      .replace(/[a-f0-9-]{36}/g, (v) => {
        if (!ids.has(v)) ids.set(v, 'id' + ids.size);
        return ids.get(v);
      }),
  );
};

async function races(db, id, http, base, other, origin, cookie) {
  const { race } = require('./mixed.cjs');
  for (const first of [base, other])
    for (const rollback of [false, true]) {
      const {
        rows: [{ id: requestId }],
      } = await db.query(
        "insert into profile_change_requests(user_id,field,value,reason) values($1,'handle','new_handle','change') returning id",
        [id],
      );
      const limit = async () =>
        (await db.query('select handle_change_limit n from users where id=$1', [id])).rows[0].n;
      const before = await limit();
      async function write(server, attempts, status) {
        const res = await http(server + '/admin/users/' + id + '/profile-identity', {
          method: 'POST',
          headers: { cookie, origin, 'content-type': 'application/json', 'X-YaneMedia-CSRF': '1' },
          body: JSON.stringify({
            action: 'grant',
            field: 'handle',
            attempts,
            decision: 'grant',
            requestId,
          }),
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(res.status, status);
        if (server !== base) assert.equal(res.headers.get('x-pilot-owner'), 'axum');
        if (status === 500) return { status, message: 'fixture failure' };
        if (status === 409) assert.equal((await res.json()).error.code, 'RESOURCE_CONFLICT');
      }
      await race(
        db,
        'moderation_events',
        rollback,
        () => write(first, 1, rollback ? 500 : 204),
        () => write(first === base ? other : base, 2, rollback ? 204 : 409),
        null,
        'account',
      );
      await db.query('drop function gate() cascade');
      assert.equal(await limit(), before + (rollback ? 2 : 1));
      assert.deepEqual(
        (
          await db.query(
            'select action,detail,status from moderation_events e join profile_change_requests r on e.entity_id=r.id::text where r.id=$1',
            [requestId],
          )
        ).rows,
        [
          {
            action: 'profile_identity_grant',
            detail: 'Адрес профиля · +' + (rollback ? 2 : 1),
            status: 'resolved',
          },
        ],
      );
    }
}
