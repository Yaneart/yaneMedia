const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const { snapshot } = require('./postgres.cjs');
const web = require('/web.cjs');

const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
const ref = 'imdb:tt0000002';
const progress = {
  sourceRef: 'direct',
  episode: { seasonNumber: 1, episodeNumber: 2 },
  positionSeconds: 123.5,
  durationSeconds: 1800,
};
const reads = [
  web.getAccountHistory,
  web.getAccountFavorites,
  web.getAccountContinueWatching,
  () => web.getOwnRating(ref),
  () => web.getProfileRatings({ kind: 'private' }, null, 20),
];
const writes = [
  () => web.recordAccountOpening(ref),
  () => web.addAccountFavorites([ref]),
  () => web.saveAccountContinueWatching(ref, progress),
  () => web.upsertRating(ref, 9),
];
const deletes = [
  () => web.deleteAccountOpening(ref),
  () => web.deleteAccountFavorite(ref),
  () => web.deleteAccountContinueWatching(ref),
  () => web.deleteRating(ref),
  web.clearAccountHistory,
];

module.exports = async function library({
  db,
  call,
  devices,
  session,
  trace,
  pilot,
  cursorSecret,
}) {
  await db.query(
    `insert into media_works(media_ref,type,slug,redirect_media_ref)
    values ($1,'movie','extra-six',null),($2,'movie','extra-seven',null),($3,'movie','old-eight',$4)`,
    [work(6), work(7), work(8), work(1)],
  );
  const owners = {};
  devices.invalid = { [session]: generateToken() };
  for (const [i, device] of ['a', 'b'].entries()) {
    const id = '10000000-0000-4000-8000-00000000000' + (i + 1);
    owners[device] = id;
    const token = generateToken();
    devices[device][session] = token;
    await db.query(
      'insert into users(id,handle,display_name,ratings_public,email_verified_at,email) values($1,$2,$2,true,now(),$3)',
      [id, 'owner_' + device, device + '@example.org'],
    );
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), id],
    );
    await db.query('insert into ratings(user_id,media_ref,value) values($1,$2,$3)', [
      id,
      work(5),
      5 + i,
    ]);
    await db.query('insert into favorites(user_id,media_ref) values($1,$2)', [id, work(8)]);
    await db.query('insert into history_items(user_id,media_ref) values($1,$2)', [id, work(5)]);
  }

  let state = await snapshot(db);
  const initial = state;
  const secondOwner = (data) =>
    Object.values(data)
      .flat()
      .filter((row) => row.user_id === owners.b);
  async function request(device, action, status = 200, options) {
    const result = await call(device, status, action, options);
    const next = await snapshot(db);
    if (status >= 400) assert.deepEqual(next, state);
    if (device === 'a') assert.deepEqual(secondOwner(next), secondOwner(state));
    const record = trace.at(-1);
    const ownRow = (rows, ref) =>
      rows.find((row) => row.user_id === owners[device] && row.media_ref === ref);
    for (const entry of result?.entries ?? []) {
      if (record.path.startsWith('/history')) {
        const row = ownRow(next.history_items, entry.mediaRef);
        assert.equal(entry.openedAt, new Date(row.opened_at).toISOString());
      } else {
        const row = ownRow(next.continue_watching_items, entry.mediaRef);
        assert.equal(entry.updatedAt, new Date(row.updated_at).toISOString());
      }
    }
    for (const item of result?.items ?? (result?.media ? [result] : [])) {
      const row = ownRow(next.ratings, item.media.mediaRef);
      assert.equal(item.createdAt, new Date(row.created_at).toISOString());
      assert.equal(item.updatedAt, new Date(row.updated_at).toISOString());
    }
    record.db = next;
    state = next;
    return result;
  }
  const a = (action, status, options) => request('a', action, status, options);
  for (const action of [...reads, ...writes, ...deletes]) {
    await request('guest', action, 401);
    await request('invalid', action, 401);
    if (!reads.includes(action)) await a(action, 403, { noCsrf: true });
  }
  for (const action of [
    () => web.recordAccountOpening('bad'),
    () => web.addAccountFavorites([ref, ref]),
    () => web.addAccountFavorites(Array.from({ length: 101 }, (_, i) => 'tmdb:' + i)),
    () => web.saveAccountContinueWatching(ref, { ...progress, positionSeconds: -1 }),
    ...[0, 1.5, 11, null].map((value) => () => web.upsertRating(ref, value)),
    () => web.getProfileRatings({ kind: 'private' }, null, 51),
  ])
    await a(action, 400);
  for (const changes of [
    { sourceRef: '' },
    { sourceRef: 'x'.repeat(513) },
    { episode: undefined },
    { episode: {} },
    { episode: { episodeNumber: 1, seasonNumber: -1 } },
    { episode: { episodeNumber: 1.2 } },
    { durationSeconds: undefined },
    { durationSeconds: -1 },
  ])
    await a(() => web.saveAccountContinueWatching(ref, { ...progress, ...changes }), 400);
  await a(() => web.saveAccountContinueWatching(work(9), progress), 400);
  await a(() => web.deleteAccountContinueWatching('bad'), 400);
  await a(() => web.getOwnRating(work(9)), 404);
  await request('guest', () => web.getRatingSummary(work(9)), 404);
  await a(() => web.upsertRating(work(9), 8), 404);
  await a(() => web.deleteRating(work(9)), 404);
  await a(() => web.recordAccountOpening(work(9)), 400);
  await a(() => web.addAccountFavorites([work(6), work(9)]), 400);
  await a(() => web.addAccountFavorites([work(6), 'tmdb:0']), 400);
  await a(() => web.addAccountFavorites([]), 400);
  await a(() => web.deleteAccountFavorite('bad'), 400);
  await a(() => web.deleteAccountOpening('bad'), 400);

  assert.deepEqual((await a(web.getAccountFavorites)).mediaRefs, [work(1)]);
  assert.equal(secondOwner(state).find((row) => row.added_at).media_ref, work(8));
  assert.deepEqual((await request('b', web.getAccountFavorites)).mediaRefs, [work(1)]);
  const summary = await request('guest', () => web.getRatingSummary('kinopoisk:2000001'));
  assert.equal(summary.count, 2);
  assert.equal(summary.average, 5.5);
  assert(state.history_items.every((row) => row.media_ref === work(1)));
  assert.equal(state.history_items.length, 2);
  assert.equal(
    state.media_works.find((row) => row.media_ref === work(5)).redirect_media_ref,
    work(1),
  );
  assert.equal(await a(reads[3]), null);
  const tables = ['history_items', 'favorites', 'continue_watching_items', 'ratings'];
  for (const [index, action] of writes.entries()) {
    const table = tables[index];
    const saved = () => state[table].filter((row) => row.media_ref === work(2));
    await a(action);
    const first = saved();
    assert.equal(first.length, 1);
    assert.equal(first[0].user_id, owners.a);
    await a(action);
    const stamp = ['opened_at', null, 'updated_at', null][index];
    if (stamp) {
      assert(Date.parse(saved()[0][stamp]) > Date.parse(first[0][stamp]));
      trace.at(-1).advanced = stamp;
      assert.deepEqual(saved(), [{ ...first[0], [stamp]: saved()[0][stamp] }]);
    } else assert.deepEqual(saved(), first);
  }
  for (const device of ['a', 'b']) {
    const results = [];
    for (const action of reads) results.push(await request(device, action));
    const [history, favorites, watching, rating, profile] = results;
    const own = device === 'a';
    const refs = own ? [work(2)] : [];
    assert.deepEqual(
      history.entries.map((item) => item.mediaRef),
      [...refs, work(1)],
    );
    assert.deepEqual(favorites.mediaRefs, [...refs, work(1)]);
    assert.deepEqual(
      watching.entries.map(({ updatedAt, ...entry }) => entry),
      own ? [{ mediaRef: work(2), ...progress }] : [],
    );
    assert.equal(rating?.value ?? null, own ? 9 : null);
    assert.deepEqual(
      profile.items.map((item) => item.value),
      own ? [9, 5] : [6],
    );
  }
  for (const [index, action] of deletes.entries()) {
    await a(action, action === deletes[3] ? 204 : 200);
    assert(!state[tables[index] ?? 'history_items'].some((row) => row.media_ref === work(2)));
  }
  assert.deepEqual(
    state.history_items,
    secondOwner(initial)
      .filter((row) => row.opened_at)
      .map((row) => ({ ...row, media_ref: work(1) })),
  );
  for (const changes of [
    {
      episode: { seasonNumber: 0, episodeNumber: 0, absoluteEpisodeNumber: 7 },
      durationSeconds: null,
    },
    { episode: { episodeNumber: 1 }, sourceRef: 'local:file', positionSeconds: 12.125 },
    { episode: null, positionSeconds: 999.9999999999999, durationSeconds: 1000 },
    { episode: null, durationSeconds: 0 },
  ]) {
    const entry = { ...progress, ...changes };
    const {
      entries: [{ updatedAt, ...actual }],
    } = await a(() => web.saveAccountContinueWatching(ref, entry));
    assert.deepEqual(actual, {
      mediaRef: work(2),
      ...entry,
      sourceRef: entry.sourceRef === 'local:file' ? 'local-torrent' : entry.sourceRef,
      positionSeconds: entry.durationSeconds === 0 ? 0 : entry.positionSeconds,
    });
  }
  assert.deepEqual(
    (await a(() => web.saveAccountContinueWatching(ref, { ...progress, positionSeconds: 1800 })))
      .entries,
    [],
  );
  for (const n of [1, 2, 3, 4, 6, 7]) {
    const list = await a(() => web.saveAccountContinueWatching(work(n), progress));
    assert.equal(list.entries[0].mediaRef, work(n));
  }
  assert.deepEqual(
    (await a(web.getAccountContinueWatching)).entries.map((row) => row.mediaRef),
    [7, 6, 4, 3, 2].map(work),
  );
  assert.equal(state.continue_watching_items.length, 5);
  const token = generateToken();
  devices.phone = { [session]: token };
  await db.query(
    "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
    [hashToken(token), owners.a],
  );
  for (const action of [writes[3], deletes[3]]) {
    const status = action === writes[3] ? 200 : 204;
    const method = status === 200 ? 'PUT' : 'DELETE';
    const used = trace.filter(
      (r) => r.method === method && r.path.endsWith('/rating') && r.limit === '30',
    ).length;
    assert.equal(used, method === 'PUT' ? 7 : 2);
    for (let i = used; i < 30; i++) await a(action, status);
    await a(action, 429);
    await request('phone', action, 429, { trailing: true });
  }
  assert.equal(
    new Set(
      trace
        .filter((r) => r.status < 400)
        .map(
          (r) =>
            r.method + ' ' + r.path.replace(/\/(?:work_|imdb%3A|kinopoisk%3A)[^/]+/, '/:mediaRef'),
        ),
    ).size,
    15,
  );
  for (const action of [writes[3], deletes[3]]) {
    await call('b', pilot ? (action === writes[3] ? 200 : 204) : 429, action, { difference: true });
  }
  const keys = (
    await db.query(`with works as (
      insert into media_works(media_ref,type,slug)
      select 'work_10000000-0000-4000-8000-'||lpad(i::text,12,'0'),'movie','library-'||i
      from generate_series(1,101) i returning media_ref)
    select media_ref from works order by media_ref`)
  ).rows.map((r) => r.media_ref);
  const context = { db, call, owners, pilot, work, keys, progress };
  await require('./watching.cjs')(context);
  await require('./favorites.cjs')(context);
  await require('./history.cjs')(context);
  await require('./library-races.cjs')(context);
  await require('./ratings.cjs')({ ...context, cursorSecret });
  trace[0].initial = initial;
  return JSON.parse(JSON.stringify(trace, (k, v) => (/(_at|At)$/.test(k) && v ? 'date' : v)));
};
