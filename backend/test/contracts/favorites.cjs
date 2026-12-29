const assert = require('node:assert/strict');
const { race } = require('./mixed.cjs');
const web = require('/web.cjs');

module.exports = async function favorites({ db, call, owners, pilot, work, keys }) {
  const a = (action, status = 200) => call('a', status, action, { difference: true });
  const refs = async (id) =>
    (
      await db.query(
        'select media_ref from favorites where user_id=$1 order by added_at desc,media_ref',
        [id],
      )
    ).rows.map((r) => r.media_ref);
  const reset = () => db.query('delete from favorites where user_id=$1', [owners.a]);
  const stale = () =>
    db.query('update favorites set media_ref=$1 where user_id=$2', [work(8), owners.a]);
  const add =
    (...refs) =>
    () =>
      web.addAccountFavorites(refs);
  const remove = (key) => () => web.deleteAccountFavorite(key);
  await stale();
  await a(add(work(8), work(6), work(9)), 400);
  assert.deepEqual(await refs(owners.a), [work(pilot ? 8 : 1)]);
  await stale();
  await db.query(`create function fail_batch() returns trigger language plpgsql as $$
    begin raise exception 'fixture failure'; end $$;
    create constraint trigger fail_batch after insert on favorites
    deferrable initially deferred for each row when (new.media_ref='${work(6)}')
    execute function fail_batch()`);
  await a(add(work(8), work(6), work(7)), 500);
  await db.query('drop function fail_batch() cascade');
  assert.deepEqual(await refs(owners.a), [work(pilot ? 8 : 1)]);
  await stale();
  assert.deepEqual((await a(remove(work(1)))).mediaRefs, pilot ? [] : [work(1)]);
  await reset();
  const batch = add(work(7), work(6), 'imdb:tt0000002', work(2));
  assert.deepEqual((await a(batch)).mediaRefs, [work(2), work(6), work(7)]);
  assert.deepEqual((await a(remove('imdb:tt0000002'))).mediaRefs, [work(6), work(7)]);
  const full = await a(add(...keys.slice(0, 100).reverse()));
  assert.deepEqual(full.mediaRefs, [...keys.slice(0, 100), work(6), work(7)]);
  assert.deepEqual(await refs(owners.a), full.mediaRefs);
  if (pilot)
    assert.deepEqual(
      await call('a', 200, web.getAccountFavorites, { direct: true, difference: true }),
      full,
    );
  await reset();

  for (const rollback of [false, true]) {
    const first = async () => {
      const result = await a(add(work(7), work(6)), rollback ? 500 : 200);
      return rollback ? { status: 500, message: 'fixture failure' } : result;
    };
    const second = () => call('phone', 200, add(work(6), work(3)), { difference: true });
    const [, list] = await race(db, 'favorites', rollback, first, second, 'ShareLock', 'favorite');
    await db.query('drop function gate() cascade');
    assert.deepEqual(list.mediaRefs, rollback ? [work(3), work(6)] : [work(3), work(6), work(7)]);
    assert.deepEqual(await refs(owners.a), list.mediaRefs);
    await reset();
  }
  assert.deepEqual(await refs(owners.b), [work(1)]);
  console.log(db.database, 'favorites batches and 2 device races passed');
};
