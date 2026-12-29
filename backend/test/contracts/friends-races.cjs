const assert = require('node:assert/strict');
const { drizzle } = require('drizzle-orm/node-postgres');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { race } = require('./mixed.cjs');
const { connected } = require('./postgres.cjs');
const { callRust } = require('./registry.cjs');

module.exports = async function races({ db, raw, base, proxy, pilot, friend, list, ref, add }) {
  const server = pilot ? proxy : base;
  const request = () => raw(server, 'a', friend('b', 'request'), {}, 204);
  const block = () => raw(base, 'b', friend('a', 'block'), {}, 204);
  const accept = () => raw(server, 'b', friend('a', 'accept'), {}, 204);
  const unblock = () => raw(server, 'b', friend('a', 'unblock'), {}, 204);
  const items = () => raw(base, 'a', list('b'));
  const count = async () =>
    Number((await db.query('select count(*) from friendships')).rows[0].count);
  for (const rollback of [false, true]) {
    await race(
      db,
      'friendships',
      rollback,
      async () => {
        if (!rollback) return request();
        await raw(server, 'a', friend('b', 'request'), {}, 500);
        return { status: 500, message: 'fixture failure' };
      },
      block,
      null,
      'alias',
    );
    await db.query('drop function gate() cascade');
    assert.equal(await count(), 0);
    await raw(server, 'a', friend('b', 'request'), {}, 409);
    await unblock();
  }
  await request();
  await race(
    db,
    'friendships',
    false,
    accept,
    () => raw(base, 'a', friend('b', 'cancel'), {}, 404),
    null,
    'alias',
  );
  await db.query('drop function gate() cascade');
  await Promise.all([raw(server, 'a', list('b'), add(1)), raw(base, 'b', list('a'), add(2))]);
  assert.deepEqual((await items()).sort(), [ref(1), ref(2)]);
  await connected(db.database, async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    let n = 10;
    for (const first of [false, true])
      for (const rollback of [false, true])
        for (const action of ['add', 'remove']) {
          const target = ref(n++),
            source = ref(n++);
          const ids = { tmdb: 9000 + n, kinopoisk: 9900 + n };
          await db.query(
            "insert into media_works(media_ref,type,slug) values ($1,'movie',$3),($2,'movie',$4)",
            [target, source, 'target-' + n, 'source-' + n],
          );
          await db.query(
            "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb',$1,$2),('kinopoisk',$3,$4)",
            [ids.tmdb, target, ids.kinopoisk, source],
          );
          await db.query('update friendships set watchlist=$1', [
            action === 'add' ? [ref(2), ref(1)] : [ref(2), source, ref(1)],
          ]);
          const bridge = { type: 'movie', title: 'Joined', ids };
          const merge = () =>
            pilot
              ? registry.resolveOrMergeVerified(bridge)
              : callRust(bridge, 'resolveOrMergeVerified', db.database);
          const write = async () => {
            const fail = first && rollback;
            const result = await raw(
              server,
              'a',
              list('b'),
              { action, mediaRef: source },
              fail ? 500 : 200,
            );
            if (fail) return { status: 500, message: 'fixture failure' };
            assert.deepEqual(
              result,
              action === 'add'
                ? [first || rollback ? source : target, ref(2), ref(1)]
                : [ref(2), ref(1)],
            );
            return result;
          };
          if (first)
            await race(db, 'friendships', rollback, write, merge, 'ShareLock', 'ExclusiveLock');
          else await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
          await db.query('drop function gate() cascade');
          const saved = first && rollback;
          assert.deepEqual(
            await items(),
            action === 'add'
              ? saved
                ? [ref(2), ref(1)]
                : [rollback ? source : target, ref(2), ref(1)]
              : saved
                ? [ref(2), target, ref(1)]
                : [ref(2), ref(1)],
          );
        }
  });
  await race(
    db,
    'friendships',
    false,
    block,
    () => raw(server, 'a', list('b'), add(1), 404),
    null,
    'watchlist',
  );
  await db.query('drop function gate() cascade');
  assert.equal(await count(), 0);
  await raw(server, 'a', list('b'), undefined, 404);
};
