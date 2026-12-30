const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');

module.exports = async ({ db, first, until, http, restart, trace, user, push, status }) => {
  const day = (n) => new Date(Date.now() + 10800000 + n * 86400000).toISOString().slice(0, 10);
  let unavailable = true;
  const provider = async (req, res) => {
    for await (const chunk of req) void chunk;
    if (unavailable) return res.writeHead(503).end();
    const data = {
      '/3/movie/90001': { title: 'Movie', release_date: day(3), poster_path: '/movie.jpg' },
      '/3/find/tt9900002': { tv_results: [{ id: 90002 }] },
      '/3/tv/90002': {
        name: 'Series',
        next_episode_to_air: { season_number: 3, episode_number: 5, air_date: day(1) },
      },
      '/api/graphql': {
        data: {
          animes: [
            {
              id: '90003',
              russian: 'Аниме',
              kind: 'tv',
              status: 'ongoing',
              episodesAired: 7,
              nextEpisodeAt: day(1) + 'T08:00:00Z',
            },
          ],
        },
      },
    }[req.url.split('?')[0]];
    res
      .writeHead(data ? 200 : 404, { 'content-type': 'application/json' })
      .end(JSON.stringify(data));
  };
  const servers = [
    createServer(provider).listen(3305, '127.0.0.1'),
    createServer(provider).listen('/fixture/providers.sock'),
  ];
  const tick = async (name, expected = 204) => {
    const response = await http('http://127.0.0.1:3302/' + name, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, expected);
  };
  const rows = async (q, args) => (await db.query(q, args)).rows;
  const queue = () => rows('select notification_id,available_at>now() future from push_deliveries');
  const work = (i) => 'work_99999999-0000-4000-8000-00000000000' + i;
  const seed = async (i, type, ns, id) => {
    await rows('insert into media_works(media_ref,type,slug) values($1,$2,$3)', [
      work(i),
      type,
      'release-' + i,
    ]);
    await rows('insert into media_work_aliases(media_ref,namespace,value) values($1,$2,$3)', [
      work(i),
      ns,
      id,
    ]);
    await rows('insert into favorites(user_id,media_ref) values($1,$2)', [user, work(i)]);
  };
  try {
    await Promise.all(servers.map((s) => once(s, 'listening')));
    await seed(1, 'movie', 'tmdb', '90001');
    await first.send('focused');
    await tick('scan');
    assert.equal((await rows('select from release_notification_checks')).length, 0);
    unavailable = false;
    const count = first.notices.length;
    const active = tick('scan');
    await until(() => first.notices.length > count);
    const card = first.notices.at(-1);
    assert(first.frames.includes('releases'));
    assert.equal(card.detail, 'Премьера через три дня');
    assert.equal(card.path, '/media/release-1');
    assert.deepEqual(await queue(), [{ notification_id: card.id, future: true }]);
    await first.send('received:' + card.id);
    await active;
    assert.deepEqual(await queue(), []);
    await rows('delete from release_notification_checks');
    await tick('scan');
    assert.equal(first.notices.length, count + 1);
    await seed(2, 'series', 'imdb', 'tt9900002');
    const interrupted = tick('scan').catch((e) => e);
    await until(() => first.notices.length > count + 1);
    const episode = first.notices.at(-1);
    assert.equal(episode.detail, 'Завтра выйдет 5-я серия 3-го сезона');
    assert.deepEqual(await queue(), [{ notification_id: episode.id, future: true }]);
    await restart();
    assert((await interrupted) instanceof Error);
    assert.equal((await queue())[0].notification_id, episode.id);
    const extend = async (id) => {
      await rows('update release_notifications set release_date=release_date+1 where id=$1', [id]);
      await rows(
        'update push_deliveries set release_date=release_date+1 where notification_id=$1',
        [id],
      );
    };
    const due = () => rows("update push_deliveries set available_at=now()-interval '1 second'");
    // Keep more than five minutes of TTL even just before midnight in Moscow.
    await extend(episode.id);
    status(429);
    await due();
    await tick('deliver');
    assert.deepEqual(await queue(), [{ notification_id: episode.id, future: true }]);
    status(201);
    await tick('deliver');
    await due();
    await Promise.all([tick('deliver'), tick('deliver')]);
    assert.deepEqual(await queue(), []);
    const sent = push.splice(7);
    assert.equal(sent.length, 2);
    for (const p of sent) {
      assert.equal(p.body.tag, episode.id);
      assert.equal(p.body.body, episode.detail);
      assert.equal(p.ttl > 0, true);
    }
    await seed(3, 'anime', 'shikimori', '90003');
    await tick('scan');
    assert.equal((await queue()).length, 1);
    await rows(
      "update users set muted_notifications=array_append(muted_notifications,'release.push') where id=$1",
      [user],
    );
    await due();
    await tick('deliver');
    assert.equal(push.length, 7);
    assert.deepEqual(await queue(), []);
    const events = await rows(
      'select event_key,title,poster_url,read_at from release_notifications order by media_ref',
    );
    assert.deepEqual(
      events.map((r) => r.event_key),
      ['movie-soon', 'episode-tomorrow:3:5', 'episode-tomorrow:0:8'],
    );
    // A changed date restores the item, including its unread state, without a new ID.
    const [old] = await rows(
      'update release_notifications set read_at=now(),cleared_at=now(),release_date=release_date-1 where media_ref=$1 returning id',
      [work(1)],
    );
    await rows("update users set muted_notifications='{}' where id=$1", [user]);
    await rows('delete from release_notification_checks where media_ref=$1', [work(1)]);
    await tick('scan');
    assert.deepEqual(
      await rows(
        'select id from release_notifications where media_ref=$1 and read_at is null and cleared_at is null',
        [work(1)],
      ),
      [old],
    );
    assert.deepEqual(await queue(), [{ notification_id: old.id, future: true }]);
    await extend(old.id);
    status(503);
    await due();
    await tick('deliver');
    assert.deepEqual(await queue(), []);
    const [rejected] = push.splice(7);
    assert.equal(rejected.body.tag, old.id);
    assert.match(decodeURIComponent(rejected.body.image), /image.tmdb.org\/t\/p\/w342\/movie.jpg/);
    await races(db, user, work(1), work(4), tick);
    trace.push({ events, card, episode, sent: sent.map((p) => p.body) });
  } finally {
    for (const server of servers) server.close();
  }
};

async function races(db, user, source, target, tick) {
  const { drizzle } = require('drizzle-orm/node-postgres');
  const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
  const { connected } = require('./postgres.cjs');
  const { race } = require('./mixed.cjs');
  const { callRust } = require('./registry.cjs');
  await db.query(
    "insert into media_works(media_ref,type,slug,created_at) values($1,'movie','earlier','2001-01-01')",
    [target],
  );
  await db.query(
    "insert into media_work_aliases(namespace,value,media_ref) values('imdb','tt9900001',$1)",
    [target],
  );
  await db.query("update users set muted_notifications='{}' where id=$1", [user]);
  await connected(db.database, async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    const bridge = { type: 'movie', title: 'Movie', ids: { tmdb: 90001, imdb: 'tt9900001' } };
    const merge = () =>
      db.database === 'public_1'
        ? callRust(bridge, 'resolveOrMergeVerified', db.database)
        : registry.resolveOrMergeVerified(bridge);
    for (const first of [true, false])
      for (const rollback of [true, false]) {
        const refs = [[source, target]];
        for (const table of ['release_notifications', 'release_notification_checks', 'favorites'])
          await db.query('delete from ' + table + ' where media_ref=any($1)', refs);
        await db.query('update media_works set redirect_media_ref=null where media_ref=$1', [
          source,
        ]);
        await db.query(
          "update media_work_aliases set media_ref=$1 where namespace='tmdb' and value='90001'",
          [source],
        );
        await db.query('insert into favorites(user_id,media_ref) values($1,$2)', [user, source]);
        const check = async () => {
          if (first && rollback) {
            await tick('scan', 500);
            return { status: 500, message: 'fixture failure' };
          }
          await tick('scan');
        };
        if (first)
          await race(
            db,
            'release_notification_checks',
            rollback,
            check,
            merge,
            'ShareLock',
            'ExclusiveLock',
          );
        else await race(db, 'media_works', rollback, merge, check, 'ExclusiveLock', 'ShareLock');
        await db.query('drop function gate() cascade');
        const sent = first ? !rollback : rollback;
        assert.deepEqual(
          (
            await db.query(
              'select media_ref from release_notifications where media_ref=any($1)',
              refs,
            )
          ).rows,
          sent ? [{ media_ref: first ? target : source }] : [],
        );
        assert.equal((await db.query('select from push_deliveries')).rowCount, Number(sent));
        assert.equal(
          (await db.query('select from release_notification_checks where media_ref=any($1)', refs))
            .rowCount,
          Number(!first && rollback),
        );
      }
  });
}
