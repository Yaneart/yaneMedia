const assert = require('node:assert/strict');
const { Agent } = require('undici');
const web = require('/web.cjs');

module.exports = async function ratings(context) {
  const { db, call, owners, pilot, work } = context;
  // Independent socket for the Nest bucket exhausted in the common trace.
  const dispatcher = new Agent({ localAddress: '127.0.0.2' });
  const b = (action, status = 200, options = {}) =>
    call('b', status, action, { dispatcher, difference: true, ...options });
  const summary = () =>
    call('guest', 200, () => web.getRatingSummary(work(5)), { difference: true, trailing: true });
  const page =
    (cursor = null) =>
    () =>
      web.getProfileRatings({ kind: 'private' }, cursor, 1);
  const count = async () => (await b(web.getPrivateProfile)).counts.ratings;
  try {
    await db.query('update users set ratings_public=false where id=$1', [owners.a]);
    assert.equal((await summary()).average, 6);
    await db.query('update users set ratings_public=false where id=$1', [owners.b]);
    assert.deepEqual(await summary(), {
      count: 0,
      average: null,
      distribution: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, 0])),
    });
    assert.equal(await count(), 1);
    const low = await b(() => web.upsertRating(work(5), 1));
    const high = await b(() => web.upsertRating(work(1), 10));
    assert.equal(high.value, 10);
    assert.equal(low.createdAt, high.createdAt);
    assert(Date.parse(high.updatedAt) > Date.parse(low.updatedAt));
    assert.deepEqual(await b(() => web.getOwnRating(work(5)), 200, { direct: true }), high);
    await db.query(`update ratings set created_at='2026-01-01 00:00:00.123456Z' where user_id=$1`, [
      owners.b,
    ]);
    await db.query(
      `insert into ratings(user_id,media_ref,value,created_at) values
    ($1,$2,8,'2026-01-01 00:00:00.123456Z'),($1,$3,9,'2026-01-01 00:00:00.123455Z')`,
      [owners.b, work(2), work(3)],
    );
    assert.equal(await count(), 3);
    for (const direct of [false, true]) {
      const first = await b(page(), 200, { direct, trailing: true });
      const second = await b(page(first.nextCursor), 200, { direct: !direct });
      const third = await b(page(second.nextCursor), 200, { direct });
      assert.deepEqual(
        [first, second, third].map((p) => p.items[0].value),
        [8, 10, 9],
      );
      assert.equal(third.nextCursor, null);
      await call('a', 400, page(first.nextCursor), { difference: true, code: 'CURSOR_INVALID' });
      await b(page(first.nextCursor + 'x'), 400, { code: 'CURSOR_INVALID' });
    }
    const { SignedCursor } = require('../../src/platform/http/signed-cursor');
    const signer = new SignedCursor({ get: () => context.cursorSecret });
    const legacy = {
      version: 1,
      collection: 'ratings',
      handle: 'owner:' + owners.b,
      mediaRef: work(2),
      addedAt: '2026-01-01T00:00:00.123Z',
      expiresAt: Date.now() + 60000,
    };
    assert.equal((await b(page(signer.encode(legacy)))).items[0].value, 10);
    for (const change of [{ expiresAt: 0 }, { collection: 'favorites' }, { handle: 'owner_b' }])
      await b(page(signer.encode({ ...legacy, ...change })), 400, { code: 'CURSOR_INVALID' });
    await b(() => web.deleteRating(work(5)), 204);
    assert.equal(await count(), 2);
    await db.query('update ratings set media_ref=$1 where user_id=$2 and media_ref=$3', [
      work(8),
      owners.b,
      work(2),
    ]);
    await b(() => web.deleteRating(work(1)), 204);
    assert.equal(await count(), pilot ? 1 : 2);
    for (const value of ['7', true]) {
      const result = await b(() => web.upsertRating(work(3), value), pilot ? 400 : 200);
      if (!pilot) assert.equal(result.value, Number(value));
      else assert.equal((await b(() => web.getOwnRating(work(3)))).value, 9);
    }
    // The first page contains the target. Registering its aliases discovers the
    // source on page two with a newer update, but an older creation date.
    await db.query('delete from ratings where user_id=$1', [owners.b]);
    await db.query('update media_works set redirect_media_ref=null where media_ref=$1', [work(5)]);
    await db.query(
      "update media_work_aliases set media_ref=$1 where namespace='kinopoisk' and value='2000001'",
      [work(5)],
    );
    await db.query(
      `insert into ratings(user_id,media_ref,value,created_at,updated_at) values
        ($1,$2,2,'2026-01-02','2026-01-02'), ($1,$3,9,'2026-01-01','2026-01-03')`,
      [owners.b, work(1), work(5)],
    );
    const joined = await b(page());
    assert.equal(await count(), 1);
    assert.equal(joined.items[0].value, pilot ? 9 : 2);
    assert.equal(joined.nextCursor === null, pilot);
    await ratingRaces(context, b);
  } finally {
    await dispatcher.close();
  }
};

async function ratingRaces({ db, owners, pilot, work, keys }, b) {
  const { drizzle } = require('drizzle-orm/node-postgres');
  const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
  const { connected } = require('./postgres.cjs');
  const { race } = require('./mixed.cjs');
  const { callRust } = require('./registry.cjs');
  const source = work(2),
    target = keys.at(-1);
  await db.query("update media_works set created_at='2001-01-01' where media_ref=$1", [target]);
  await db.query(
    "insert into media_work_aliases(namespace,value,media_ref) values('tmdb','76543',$1)",
    [target],
  );
  await connected(db.database, async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    const bridge = { type: 'movie', title: 'South', ids: { tmdb: 76543, imdb: 'tt0000002' } };
    const merge = () =>
      pilot
        ? registry.resolveOrMergeVerified(bridge)
        : callRust(bridge, 'resolveOrMergeVerified', db.database);
    for (const first of [true, false])
      for (const rollback of [true, false])
        for (const remove of [true, false]) {
          await db.query('update media_works set redirect_media_ref=null where media_ref=$1', [
            source,
          ]);
          await db.query(
            "update media_work_aliases set media_ref=$1 where namespace='imdb' and value='tt0000002'",
            [source],
          );
          await db.query('delete from ratings');
          await db.query(
            'insert into ratings(user_id,media_ref,value) values ($1,$3,4),($2,$3,7)',
            [owners.a, owners.b, source],
          );
          const write = async () => {
            const fail = first && rollback;
            const result = await b(
              () => (remove ? web.deleteRating(source) : web.upsertRating(source, 9)),
              fail ? 500 : remove ? 204 : 200,
            );
            if (fail) return { status: 500, message: 'fixture failure' };
            if (!remove)
              assert.equal(result.media.mediaRef, pilot && !first && !rollback ? target : source);
            return result;
          };
          if (first)
            await race(db, 'ratings', rollback, write, merge, 'ShareLock', 'ExclusiveLock');
          else await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
          await db.query('drop function gate() cascade');
          const final = first || !rollback ? target : source;
          const rows = await db.query(
            'select user_id,media_ref,value from ratings order by user_id',
          );
          assert.deepEqual(
            rows.rows.map((r) => Object.values(r)),
            [
              [owners.a, final, 4],
              ...(first && rollback
                ? [[owners.b, final, 7]]
                : remove
                  ? []
                  : [[owners.b, final, 9]]),
            ],
          );
        }
    console.log(db.database, 'ratings cursors, visibility, counts and 8 HTTP races passed');
  });
}
