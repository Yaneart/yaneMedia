const assert = require('node:assert/strict');
const web = require('/web.cjs');

module.exports = async function history({ db, call, owners, pilot, work, keys }) {
  const a = (action, status = 200) => call('a', status, action, { difference: true });
  const refs = (id) =>
    db
      .query(
        'select media_ref from history_items where user_id=$1 order by opened_at desc,media_ref',
        [id],
      )
      .then(({ rows }) => rows.map((r) => r.media_ref));
  const list = async (action) => {
    const expected = await a(action);
    const all = await refs(owners.a);
    assert.deepEqual(
      expected.entries.map((e) => e.mediaRef),
      pilot ? all.slice(0, 100) : all,
    );
    assert.deepEqual(await refs(owners.b), [work(1)]);
    return all;
  };
  await db.query(`insert into history_items(user_id,media_ref) values ($1,$2)`, [
    owners.a,
    work(8),
  ]);
  // Fail the DELETE at commit after resolving an old reference.
  await db.query(`create function fail_remove() returns trigger language plpgsql as $$
    begin raise exception 'fixture failure'; end $$;
    create constraint trigger fail_remove after delete on history_items
    deferrable initially deferred for each row when (old.media_ref='${work(1)}')
    execute function fail_remove()`);
  await a(() => web.deleteAccountOpening(work(8)), 500);
  await db.query('drop function fail_remove() cascade');
  assert.deepEqual(await refs(owners.a), [work(pilot ? 8 : 1)]);
  await db.query('update history_items set media_ref=$1 where user_id=$2', [work(8), owners.a]);
  // Deleting the current key must also remove an opening still stored under its old key.
  assert.deepEqual(await list(() => web.deleteAccountOpening(work(1))), pilot ? [] : [work(1)]);
  await list(web.clearAccountHistory);
  await db.query('insert into history_items(user_id,media_ref) values ($1,$2)', [
    owners.a,
    work(8),
  ]);
  assert.deepEqual(await list(web.getAccountHistory), [work(1)]);
  assert.deepEqual(await list(() => web.deleteAccountOpening(work(8))), []);
  await db.query(
    `insert into history_items(user_id,media_ref,opened_at)
    select $1,ref,'2020-01-01' from unnest($2::text[]) ref`,
    [owners.a, keys],
  );
  assert.deepEqual(await list(web.getAccountHistory), keys);
  assert.equal(keys.length, 101);
  assert.deepEqual(await list(() => web.recordAccountOpening(keys[100])), [
    keys[100],
    ...keys.slice(0, 100),
  ]);
  if (pilot) {
    const rollback = await call('a', 200, web.getAccountHistory, {
      direct: true,
      difference: true,
    });
    assert.deepEqual(
      rollback.entries.map((e) => e.mediaRef),
      [keys[100], ...keys.slice(0, 100)],
    );
  }
  assert.deepEqual(await list(() => web.deleteAccountOpening(keys[100])), keys.slice(0, 100));
  await list(() => web.recordAccountOpening(keys[100]));
  assert.equal((await refs(owners.a)).length, 101);
  assert.deepEqual(await list(web.clearAccountHistory), []);
};
