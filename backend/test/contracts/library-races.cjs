const assert = require('node:assert/strict');
const { drizzle } = require('drizzle-orm/node-postgres');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { canonicalizeUserMedia } = require('../../src/user-media/user-media-canonicalization');
const { connected } = require('./postgres.cjs');
const { race } = require('./mixed.cjs');
const { callRust } = require('./registry.cjs');
const web = require('/web.cjs');

module.exports = async function libraryRaces({ db, call, owners, pilot, keys, progress }) {
  const a = (action, status = 200) => call('a', status, action, { difference: true });
  const refs = (id) =>
    db
      .query(
        'select media_ref from history_items where user_id=$1 order by opened_at desc,media_ref',
        [id],
      )
      .then(({ rows }) => rows.map((r) => r.media_ref));
  await connected(db.database, async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    let n = 0;
    async function globalRaces(table, actions) {
      const refs = async (id) =>
        (
          await db.query(`select media_ref from ${table} where user_id=$1 order by media_ref`, [id])
        ).rows.map((r) => r.media_ref);
      for (const first of [false, true])
        for (const rollback of [false, true])
          for (const method of Object.keys(actions)) {
            const target = keys[n++],
              source = keys[n++];
            const ids = { tmdb: 800 + n, kinopoisk: 900 + n };
            await db.query(
              "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb',$1,$2),('kinopoisk',$3,$4)",
              [ids.tmdb, target, ids.kinopoisk, source],
            );
            await db.query(`delete from ${table} where user_id=$1`, [owners.a]);
            const seed =
              table === 'continue_watching_items'
                ? "insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds) values ($1,$2,'old',1)"
                : `insert into ${table}(user_id,media_ref) values ($1,$2)`;
            await db.query(seed, [owners.b, source]);
            if (method !== 'add') await db.query(seed, [owners.a, source]);
            const bridge = { type: 'movie', title: 'Joined', ids };
            const merge = () =>
              pilot
                ? registry.resolveOrMergeVerified(bridge)
                : callRust(bridge, 'resolveOrMergeVerified', db.database);
            const action = () => actions[method](source);
            const write = async () => {
              const fail = first && rollback;
              const result = await a(action, fail ? 500 : 200);
              if (fail) return { status: 500, message: 'fixture failure' };
              assert.equal((result.entries ?? result.mediaRefs).length, method === 'add' ? 1 : 0);
              return result;
            };
            const other = await refs(owners.b);
            const results = first
              ? await race(db, table, rollback, write, merge, 'ShareLock', 'ExclusiveLock')
              : await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
            await db.query('drop function gate() cascade');
            const merged = first || !rollback;
            if (merged) assert.equal(results[first ? 1 : 0].mediaRef, target);
            const final = merged ? target : source;
            assert.deepEqual(
              await refs(owners.b),
              other.map((k) => (k === source ? final : k)).sort(),
            );
            assert.deepEqual(
              await refs(owners.a),
              (method === 'add') !== (first && rollback) ? [final] : [],
            );
          }
    }
    await globalRaces('history_items', {
      add: web.recordAccountOpening,
      remove: web.deleteAccountOpening,
      clear: () => web.clearAccountHistory(),
    });
    await globalRaces('favorites', {
      add: (key) => web.addAccountFavorites([key]),
      remove: web.deleteAccountFavorite,
    });
    await globalRaces('continue_watching_items', {
      add: (key) => web.saveAccountContinueWatching(key, progress),
      remove: web.deleteAccountContinueWatching,
      complete: (key) =>
        web.saveAccountContinueWatching(key, { ...progress, positionSeconds: 1800 }),
    });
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
    console.log(db.database, '14 history, 8 favorites and 12 progress HTTP races passed');
  });
};
