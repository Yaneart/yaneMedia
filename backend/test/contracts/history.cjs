const assert = require('node:assert/strict');
const { drizzle } = require('drizzle-orm/node-postgres');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { canonicalizeUserMedia } = require('../../src/user-media/user-media-canonicalization');
const { connected } = require('./postgres.cjs');
const { race } = require('./mixed.cjs');
const { callRust } = require('./registry.cjs');
const web = require('/web.cjs');

module.exports = async function history({ db, call, owners, pilot, work }) {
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
    `with works as (
      insert into media_works(media_ref,type,slug)
      select 'work_10000000-0000-4000-8000-'||lpad(i::text,12,'0'),'movie','history-'||i
      from generate_series(1,101) i returning media_ref)
    insert into history_items(user_id,media_ref,opened_at)
    select $1,media_ref,'2020-01-01' from works`,
    [owners.a],
  );
  const keys = await list(web.getAccountHistory);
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

  await connected(db.database, async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    let n = 0;
    for (const first of [false, true])
      for (const rollback of [false, true])
        for (const method of ['open', 'remove', 'clear']) {
          const target = keys[n++],
            source = keys[n++];
          const ids = { tmdb: 800 + n, kinopoisk: 900 + n };
          await db.query(
            "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb',$1,$2),('kinopoisk',$3,$4)",
            [ids.tmdb, target, ids.kinopoisk, source],
          );
          await db.query('delete from history_items where user_id=$1', [owners.a]);
          await db.query('insert into history_items(user_id,media_ref) values ($1,$2)', [
            owners.b,
            source,
          ]);
          if (method !== 'open')
            await db.query('insert into history_items(user_id,media_ref) values ($1,$2)', [
              owners.a,
              source,
            ]);
          const bridge = { type: 'movie', title: 'Joined', ids };
          const merge = () =>
            pilot
              ? registry.resolveOrMergeVerified(bridge)
              : callRust(bridge, 'resolveOrMergeVerified', db.database);
          const action = {
            open: () => web.recordAccountOpening(source),
            remove: () => web.deleteAccountOpening(source),
            clear: web.clearAccountHistory,
          }[method];
          const write = async () => {
            const fail = first && rollback;
            const result = await a(action, fail ? 500 : 200);
            if (fail) return { status: 500, message: 'fixture failure' };
            assert.equal(result.entries.length, method === 'open' ? 1 : 0);
            return result;
          };
          const other = await refs(owners.b);
          const results = first
            ? await race(db, 'history_items', rollback, write, merge, 'ShareLock', 'ExclusiveLock')
            : await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
          await db.query('drop function gate() cascade');
          const merged = first || !rollback;
          if (merged) assert.equal(results[first ? 1 : 0].mediaRef, target);
          const final = merged ? target : source;
          assert.deepEqual(
            await refs(owners.b),
            other.map((k) => (k === source ? final : k)),
          );
          assert.deepEqual(
            await refs(owners.a),
            (method === 'open') !== (first && rollback) ? [final] : [],
          );
        }
    for (const rollback of [false, true]) {
      const target = keys[n++],
        source = keys[n++];
      await db.query('delete from history_items where user_id=$1', [owners.a]);
      await db.query('insert into history_items(user_id,media_ref) values ($1,$3),($2,$3)', [
        owners.a,
        owners.b,
        source,
      ]);
      const other = await refs(owners.b);
      const mappings = [{ sourceMediaRef: source, canonicalMediaRef: target }];
      const move = () =>
        pilot
          ? canonicalizeUserMedia(drizzle(client), mappings, owners.a)
          : callRust({ mappings, userId: owners.a }, 'canonicalizeUserMedia', db.database);
      const remove = () => a(() => web.deleteAccountOpening(target));
      const [, result] = await race(
        db,
        'history_items',
        rollback,
        move,
        remove,
        'ExclusiveLock',
        'ShareLock',
      );
      await db.query('drop function gate() cascade');
      const expected = rollback ? [source] : [];
      assert.deepEqual(
        result.entries.map((e) => e.mediaRef),
        expected,
      );
      assert.deepEqual(await refs(owners.a), expected);
      assert.deepEqual(await refs(owners.b), other);
    }
    console.log(db.database, 'history limit and 14 HTTP races passed');
  });
};
