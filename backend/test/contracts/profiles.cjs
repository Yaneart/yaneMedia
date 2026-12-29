const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const { SignedCursor } = require('../../src/platform/http/signed-cursor');
const { setTimeout: delay } = require('node:timers/promises');
const { snapshot } = require('./postgres.cjs');
const web = require('/web.cjs');

module.exports = async function profiles({
  db,
  call,
  devices,
  session,
  trace,
  http,
  base,
  cursorSecret,
}) {
  const a = '10000000-0000-4000-8000-000000000001';
  const b = '10000000-0000-4000-8000-000000000002';
  const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
  const signer = new SignedCursor({ get: () => cursorSecret });
  await db.query(
    `insert into users(id,handle,display_name,role,email,ratings_public,favorites_public,sponsor_since,avatar_frame)
  values ($1,'pilot_a','First  Pilot','admin','a@example.org',true,true,now(),'gold'),
  ($2,'pilot_b','Pilot','user','b@example.org',true,true,null,null)`,
    [a, b],
  );
  for (const [device, id] of [
    ['a', a],
    ['b', b],
  ]) {
    const token = generateToken();
    devices[device][session] = token;
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), id],
    );
  }
  await db.query('insert into user_blocks(blocker_id,blocked_id) values($1,$2)', [a, b]);
  await db.query('insert into history_items(user_id,media_ref) values($1,$2)', [a, work(4)]);
  await db.query(
    "insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds) values($1,$2,'direct',71)",
    [a, work(4)],
  );
  for (const n of [1, 2, 3]) {
    const date = '2026-01-01T00:00:00.12345' + (n === 3 ? 5 : 6) + 'Z';
    await db.query('insert into favorites(user_id,media_ref,added_at) values($1,$2,$3)', [
      a,
      work(n),
      date,
    ]);
    await db.query(
      'insert into ratings(user_id,media_ref,value,created_at,updated_at) values($1,$2,$3,$4,$4)',
      [a, work(n), n, date],
    );
  }
  await db.query(
    `with r as (insert into reviews(user_id,media_ref,title,body,publication_state)
  values ($1,$2,'Title',repeat('a',25),'published'),($1,$3,'Hidden',repeat('b',25),'moderation_hidden')
  returning review_id) insert into review_comments(user_id,review_id,body) select $1,review_id,'test' from r`,
    [a, work(2), work(3)],
  );
  await db.query(
    `with c as (insert into media_comments(user_id,media_ref,body,publication_state)
  values ($1,$2,'hidden','moderation_hidden') returning comment_id)
  insert into media_comments(user_id,media_ref,body,parent_comment_id) select $1,$2,'reply',comment_id from c`,
    [a, work(2)],
  );
  const get = (action, status = 200, options = {}) => call('guest', status, action, options);
  const missing = { code: 'PROFILE_NOT_FOUND' };
  const invalid = { code: 'CURSOR_INVALID' };
  const search = (q) => () => web.searchPublicProfiles(q);
  const profile = () => web.getPublicProfile('PILOT_A');
  assert.deepEqual(await get(search(' Pilot ')), [
    { handle: 'pilot_b', displayName: 'Pilot', avatarUrl: null, isAdmin: false },
    { handle: 'pilot_a', displayName: 'First  Pilot', avatarUrl: null, isAdmin: true },
  ]);
  for (const q of ['@PILOT_A', 'first   pilot']) assert.equal((await get(search(q))).length, 1);
  for (const q of ['@pi', '%_', 'a', 'a\0b']) assert.deepEqual(await get(search(q)), []);
  await get(() => web.apiRequest('/profiles?extra=1'), 400);
  for (const device of ['guest', 'a', 'b']) {
    const p = await call(device, 200, profile);
    assert.equal(trace.at(-1).location, '/api/v1/profiles/pilot_a');
    assert.deepEqual(p, {
      handle: 'pilot_a',
      displayName: 'First  Pilot',
      avatarUrl: null,
      isAdmin: true,
      isSponsor: true,
      avatarFrame: 'gold',
      bio: '',
      joinedAt: p.joinedAt,
      visibility: { ratings: true, favorites: true },
      counts: { ratings: 3, favorites: 3, reviews: 1, comments: 1 },
    });
  }
  for (const name of ['admin', 'bad-name', 'absent'])
    await get(() => web.getPublicProfile(name), 404, missing);
  const cursors = {};
  for (const collection of ['ratings', 'favorites']) {
    const page =
      (cursor = null, handle = 'pilot_a', limit = 1) =>
      () =>
        collection === 'ratings'
          ? web.getProfileRatings({ kind: 'public', handle }, cursor, limit)
          : web.getPublicFavorites(handle, cursor, limit);
    const key = (p) => (p.items[0].media ?? p.items[0]).mediaRef;
    for (const direct of [true, false]) {
      const first = await get(page(), 200, { direct, trailing: true });
      const second = await get(page(first.nextCursor), 200, { direct: !direct });
      const third = await get(page(second.nextCursor), 200, { direct });
      assert.deepEqual([first, second, third].map(key), [work(2), work(1), work(3)]);
      assert.equal(third.nextCursor, null);
      cursors[collection] = first.nextCursor;
    }
    const full = page(null, 'pilot_a', 20);
    const visible = await get(full);
    assert.equal(visible.items.length, 3);
    assert.deepEqual(await call('b', 200, full), visible);
    assert.deepEqual(await get(full), visible);
    // Pause the actual page SELECT after its first visibility check.
    for (const empty of [false, true]) {
      const last = signer.encode({
        version: 2,
        collection,
        handle: 'pilot_a',
        mediaRef: work(3),
        addedAt: '2026-01-01T00:00:00.123455Z',
        expiresAt: Date.now() + 60000,
      });
      await db.query('begin');
      await db.query('lock table ' + collection + ' in access exclusive mode');
      const pending = http(
        base + '/profiles/pilot_a/' + collection + (empty ? '?cursor=' + last : ''),
        {
          signal: AbortSignal.timeout(5000),
        },
      );
      const deadline = Date.now() + 3000;
      while (
        !(
          await db.query(
            'select from pg_locks where relation=$1::regclass and not granted and pg_backend_pid()=any(pg_blocking_pids(pid))',
            [collection],
          )
        ).rowCount
      ) {
        assert(Date.now() < deadline);
        await delay(10);
      }
      const close = collection === 'ratings';
      await db.query(
        close
          ? 'update users set ratings_public=false where id=$1'
          : "update users set handle='renamed_a' where id=$1",
        [a],
      );
      if (!close) await db.query("update users set handle='pilot_a' where id=$1", [b]);
      await db.query('commit');
      const denied = await pending;
      assert.equal(denied.status, 404);
      assert.equal(denied.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await denied.json(), trace.find((r) => r.status === 404).body);
      if (!close) await db.query("update users set handle='pilot_b' where id=$1", [b]);
      await db.query("update users set handle='pilot_a',ratings_public=true where id=$1", [a]);
    }
    const cursor = cursors[collection];
    const legacy = {
      version: 1,
      collection,
      handle: 'pilot_a',
      mediaRef: work(2),
      addedAt: '2026-01-01T00:00:00.123Z',
      expiresAt: Date.now() + 60000,
    };
    assert.equal(key(await get(page(signer.encode(legacy)))), work(1));
    await get(page(signer.encode({ ...legacy, expiresAt: 0 })), 400, invalid);
    await get(page(cursor + 'x'), 400, invalid);
    await get(page(cursor, 'pilot_b'), 400, invalid);
    if (collection === 'favorites') await get(page(cursors.ratings), 400, invalid);
    await get(page(null, 'pilot_a', 51), 400);
    await db.query('update users set ' + collection + '_public=false where id=$1', [a]);
    const before = await snapshot(db);
    for (const device of ['guest', 'a', 'b']) {
      await call(device, 404, page(cursor), missing);
      assert.equal((await call(device, 200, profile)).counts[collection], null);
    }
    await get(page('broken'), 404, missing);
    await get(page(null, 'absent'), 404, missing);
    assert.deepEqual(trace.at(-1).body, trace.at(-2).body);
    assert.deepEqual(await snapshot(db), before);
    await db.query('update users set ' + collection + '_public=true where id=$1', [a]);
  }
  await db.query("update users set handle='renamed_a' where id=$1", [a]);
  await get(profile, 404, missing);
  await get(() => web.getPublicFavorites('renamed_a', cursors.favorites, 1), 400, invalid);
  await db.query("update users set handle='pilot_a' where id=$1", [b]);
  assert.equal((await get(profile)).displayName, 'Pilot');
  await get(() => web.getPublicFavorites('pilot_a', cursors.favorites, 1), 400, invalid);
  await get(
    () => web.getProfileRatings({ kind: 'public', handle: 'pilot_a' }, cursors.ratings, 1),
    400,
    invalid,
  );
  for (let i = trace.filter((r) => r.path === '/profiles').length; i < 60; i++)
    await get(search('xx'));
  await get(search('pilot'), 429, { forwarded: '192.0.2.4' });
  await get(profile);
  for (const r of trace) {
    assert(
      !/email|history|progress|positionSeconds|userId|telegram|sponsorUntil|remainingChanges|kidsPin|password|10000000-0000/i.test(
        JSON.stringify(r.body),
      ),
    );
    if (r.body.data?.nextCursor) {
      const payload = JSON.parse(Buffer.from(r.body.data.nextCursor.split('.')[0], 'base64url'));
      assert(!JSON.stringify(payload).includes(a));
      r.body.data.nextCursor = 'signed';
    }
    r.query = r.query.replace(/cursor=[^&]+/, 'cursor=signed');
  }
  return trace;
};
