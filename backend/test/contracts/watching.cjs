const assert = require('node:assert/strict');
const { race } = require('./mixed.cjs');
const web = require('/web.cjs');

module.exports = async function watching({ db, call, owners, pilot, work, progress }) {
  const read = web.getAccountContinueWatching;
  const save =
    (key, changes = {}) =>
    () =>
      web.saveAccountContinueWatching(key, { ...progress, ...changes });
  const remove = (key) => () => web.deleteAccountContinueWatching(key);
  const a = (action, status = 200) => call('a', status, action, { difference: true });
  const reset = () => db.query('delete from continue_watching_items where user_id=$1', [owners.a]);
  const stale = async () => {
    await reset();
    await db.query(
      `insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds)
      values ($1,$2,'old',10)`,
      [owners.a, work(8)],
    );
  };
  await db.query(
    `insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds)
    values ($1,$2,'private',99)`,
    [owners.b, work(8)],
  );
  await stale();
  await a(save(work(8), { episode: { episodeNumber: -1 } }), 400);
  const oldKeys = async () =>
    (await db.query('select media_ref from continue_watching_items where media_ref=$1', [work(8)]))
      .rowCount;
  assert.equal(await oldKeys(), 2);
  const {
    entries: [entry],
  } = await a(read);
  assert.equal(entry.mediaRef, work(1));
  assert.equal(entry.sourceRef, 'old');
  assert.equal(await oldKeys(), 1);
  for (const action of [remove(work(1)), save(work(1), { positionSeconds: 1801 })]) {
    await stale();
    const result = await a(action);
    assert.deepEqual(
      result.entries.map((e) => e.mediaRef),
      pilot ? [] : [work(1)],
    );
    console.log(db.database, 'remaining after removal/completion', result.entries.length);
  }
  await stale();
  await db.query(`create function fail_progress() returns trigger language plpgsql as $$
    begin raise exception 'fixture failure'; end $$;
    create constraint trigger fail_progress after update or insert on continue_watching_items
    deferrable initially deferred for each row when (new.source_ref='direct')
    execute function fail_progress()`);
  await a(save(work(8)), 500);
  await db.query('drop function fail_progress() cascade');
  const { rows } = await db.query(
    'select media_ref,source_ref from continue_watching_items where user_id=$1',
    [owners.a],
  );
  assert.deepEqual(rows, [{ media_ref: work(pilot ? 8 : 1), source_ref: 'old' }]);
  await reset();
  const phone = (action) => call('phone', 200, action, { difference: true });
  const key = work(2);
  const alias = 'imdb:tt0000002';
  const first = await a(save(alias));
  assert.deepEqual(await phone(read), first);
  assert.deepEqual((await phone(remove(key))).entries, []);
  // A delayed PUT has no client revision. It can also be an intentional replay.
  const late = await a(save(alias, { positionSeconds: 8.75 }));
  assert.equal(late.entries[0].positionSeconds, 8.75);
  assert.deepEqual(await phone(read), late);
  if (pilot)
    assert.deepEqual(await call('phone', 200, read, { direct: true, difference: true }), late);
  assert.deepEqual((await phone(save(key, { positionSeconds: 1800 }))).entries, []);
  assert.deepEqual((await a(read)).entries, []);
  for (const rollback of [false, true]) {
    await reset();
    for (const n of [1, 2, 3, 4, 6]) await a(save(work(n)));
    const start = async () => {
      const result = await a(save(work(7)), rollback ? 500 : 200);
      return rollback ? { status: 500, message: 'fixture failure' } : result;
    };
    const [, result] = await race(
      db,
      'continue_watching_items',
      rollback,
      start,
      () => phone(save(work(1), { positionSeconds: 7 })),
      'ShareLock',
      'progress',
    );
    await db.query('drop function gate() cascade');
    const expected = (rollback ? [1, 6, 4, 3, 2] : [1, 7, 6, 4, 3]).map(work);
    assert.deepEqual(
      result.entries.map((e) => e.mediaRef),
      expected,
    );
    assert.equal(result.entries[0].positionSeconds, 7);
    assert.deepEqual(await a(read), result);
    const stored = await db.query(
      'select media_ref from continue_watching_items where user_id=$1 order by updated_at desc,media_ref',
      [owners.a],
    );
    assert.deepEqual(
      stored.rows.map((r) => r.media_ref),
      expected,
    );
  }
  await reset();
  assert.equal(await oldKeys(), 1);
  const other = await call('b', 200, read, { difference: true });
  assert.equal(other.entries[0].sourceRef, 'private');
  assert.equal(other.entries[0].positionSeconds, 99);
};
