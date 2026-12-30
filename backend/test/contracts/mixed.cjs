const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { drizzle } = require('drizzle-orm/node-postgres');
const { HistoryRepository } = require('../../src/history/history.repository');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { canonicalizeUserMedia } = require('../../src/user-media/user-media-canonicalization');
const { MediaCommentsService } = require('../../src/media-comments/media-comments.service');
const { MediaCommentsRepository } = require('../../src/media-comments/media-comments.repository');
const {
  ReleaseNotificationsScheduler,
} = require('../../src/release-notifications/release-notifications.scheduler');

const shared = 'ShareLock';
const exclusive = 'ExclusiveLock';

// Check the actual blocking edge and lock order, independent of process startup times.
async function waiting(db, blocker, mode) {
  const deadline = Date.now() + 3000;
  do {
    const { rows } = await db.query(
      `
      select l.pid, l.locktype, l.classid, l.objid, l.objsubid, l.mode, a.query,
        array(select mode from pg_locks where pid=l.pid and granted and locktype='advisory'
          and classid=725134 and objid=7 and objsubid=2) as held,
        exists(select from pg_locks where pid=l.pid and granted and mode='RowShareLock'
          and relation in ('users'::regclass,'media_works'::regclass)) as early
      from pg_locks l join pg_stat_activity a using(pid)
      where not l.granted and $1=any(pg_blocking_pids(l.pid))`,
      [blocker],
    );
    if (rows.length) {
      const [lock] = rows;
      if (mode === 'gate') {
        assert.deepEqual([lock.classid, lock.objid], [900, 1]);
      } else if (mode === 'row') {
        assert.equal(lock.locktype, 'transactionid');
        assert.match(lock.query, lock.held.length ? /for no key update/i : /for update/i);
      } else if (mode === 'account') {
        assert.equal(lock.locktype, 'transactionid');
        assert.deepEqual(lock.held, []);
        // The first activity snapshot can precede the wait observed in pg_locks.
        // The test still owns the blocker, so read the waiting statement again.
        await db.query('select pg_stat_clear_snapshot()');
        const {
          rows: [activity],
        } = await db.query(
          'select query from pg_stat_activity where pid=$1 and $2=any(pg_blocking_pids(pid))',
          [lock.pid, blocker],
        );
        assert.match(activity.query, /from "?users"?.*for update/is);
      } else if (mode === 'decision') {
        assert.equal(lock.locktype, 'transactionid');
        assert.match(lock.query, /content_reports/i);
      } else if (mode === 'progress') {
        assert.equal(lock.locktype, 'transactionid');
        assert.deepEqual(lock.held, [shared]);
        assert.match(lock.query, /from "?users"?.*for update/is);
      } else if (mode === 'watchlist') {
        assert.equal(lock.locktype, 'transactionid');
        assert.deepEqual(lock.held, [shared]);
        assert.match(lock.query, /update "?friendships"?/i);
      } else if (mode === 'favorite') {
        assert.equal(lock.locktype, 'transactionid');
        assert.deepEqual(lock.held, [shared]);
        assert.match(lock.query, /insert into "?favorites"?/i);
      } else if (mode === 'alias') {
        assert.equal(lock.objsubid, 1);
        assert.equal(lock.mode, exclusive);
      } else {
        assert.deepEqual(
          [lock.classid, lock.objid, lock.objsubid, lock.mode, lock.held, lock.early],
          [725134, 7, 2, mode, [], false],
        );
      }
      return lock;
    }
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail('No PostgreSQL wait for ' + mode);
}

// Stop the real transaction at commit, after all its writes. Followers pass the open gate.
async function race(db, table, rollback, first, second, held, wait) {
  await db.query(`
    create function gate() returns trigger language plpgsql as $$
    begin
      if not pg_try_advisory_xact_lock(900,1) then
        perform pg_advisory_xact_lock(900,1);
        ${rollback ? "raise exception 'fixture failure';" : ''}
      end if;
      return null;
    end $$;
    create constraint trigger gate after insert or update or delete on ${table}
      deferrable initially deferred for each row execute function gate();
    select pg_advisory_lock(900,1)`);
  const pending = [];
  let results;
  function start(run) {
    // Observe failures immediately, then report them after releasing both connections.
    pending.push(
      run().catch((error) =>
        error.cause?.message === 'fixture failure'
          ? { status: 500, message: 'fixture failure' }
          : error,
      ),
    );
  }
  try {
    start(first);
    const leader = await waiting(db, db.processID, 'gate');
    assert.deepEqual(leader.held, held ? [held] : []);
    start(second);
    const follower = await waiting(db, leader.pid, wait);
    if (wait === 'row') assert.deepEqual(follower.held, held ? [] : [exclusive]);
  } finally {
    await db.query('select pg_advisory_unlock(900,1)');
    results = await Promise.all(pending);
  }
  for (const result of results) if (result instanceof Error) throw result;
  if (!rollback) assert.equal(results[0]?.status, undefined);
  assert.notEqual(results[1]?.status, 500);
  if (rollback) assert.deepEqual(results[0], { status: 500, message: 'fixture failure' });
  return results;
}

module.exports = async function mixed({
  connected,
  callRust,
  target,
  source,
  owner,
  bridge,
  snapshot,
}) {
  let count = 0;
  async function scenario(label, run) {
    await connected('postgres', async (admin) => {
      await admin.query('create database mixed template mixed_seed');
      try {
        await connected('mixed', (db) =>
          connected('mixed', (client) => run(db, { db: drizzle(client) })),
        );
        count++;
      } catch (error) {
        console.error(label);
        throw error;
      } finally {
        await admin.query('drop database mixed');
      }
    });
  }
  const rust = (method, input) => callRust(input, method, 'mixed');
  const merge = () => rust('resolveOrMergeVerified', bridge);

  for (const rollback of [false, true]) {
    for (const first of [true, false]) {
      await scenario('reply first=' + first + ' rollback=' + rollback, async (db, service) => {
        await db.query('update users set email_verified_at=now()');
        const comments = new MediaCommentsService(new MediaCommentsRepository(service));
        const parent = (await db.query("select comment_id from media_comments where body='root'"))
          .rows[0].comment_id;
        const publish = async () => {
          try {
            return await comments.create(owner.slice(0, -1) + '2', source, {
              body: 'new',
              parentCommentId: parent,
            });
          } catch (e) {
            if (e.getStatus?.() === 404) return 404;
            throw e;
          }
        };
        const results = first
          ? await race(db, 'media_comments', rollback, publish, merge, null, 'row')
          : await race(db, 'media_works', rollback, merge, publish, exclusive, 'row');
        const state = await snapshot(db);
        const created = first ? !rollback : rollback;
        const ref = first || !rollback ? target : source;
        assert.equal(state.media_comments.length, created ? 3 : 2);
        assert.ok(state.media_comments.every((c) => c.media_ref === ref));
        assert.equal(state.comment_reply_notifications.length, created ? 2 : 1);
        const result = results[first ? 0 : 1];
        if (created) {
          const reply = state.media_comments.find((c) => c.body === 'new');
          assert.equal(reply.comment_id, result.commentId);
          assert.equal(reply.parent_comment_id, parent);
          assert.ok(
            state.comment_reply_notifications.some(
              (n) =>
                n.comment_id === reply.comment_id &&
                n.target_id === parent &&
                n.recipient_id === owner,
            ),
          );
        } else if (!first) assert.equal(result, 404);
      });
    }
    for (const rustWriter of [false, true]) {
      const label = 'Rust writer=' + rustWriter + ' rollback=' + rollback;
      for (const action of ['upsert', 'remove', 'clear', 'writer first', 'personal']) {
        await scenario(action + ' ' + label, async (db, service) => {
          const checks = (
            await db.query(
              "insert into release_notification_checks values ($1,'2025-01-01 00:00Z'),($2,'2025-01-02 00:00Z') returning *",
              [target, source],
            )
          ).rows;
          const history = new HistoryRepository(service);
          const personal = action === 'personal';
          const first = action === 'writer first';
          const method = first ? 'upsert' : personal ? 'remove' : action;
          const key = personal ? target : source;
          const write = () =>
            rustWriter
              ? rust(method, { userId: owner, mediaRef: key })
              : history[method](owner, key);
          const mappings = [{ sourceMediaRef: source, canonicalMediaRef: target }];
          const move = personal
            ? () =>
                rustWriter
                  ? canonicalizeUserMedia(service.db, mappings, owner)
                  : rust('canonicalizeUserMedia', { mappings, userId: owner })
            : () =>
                rustWriter
                  ? new MediaRegistryService(service).resolveOrMergeVerified(bridge)
                  : merge();
          if (method === 'upsert')
            await db.query('delete from history_items where user_id=$1', [owner]);
          const result = first
            ? await race(db, 'history_items', rollback, write, move, shared, exclusive)
            : await race(
                db,
                personal ? 'history_items' : 'media_works',
                rollback,
                move,
                write,
                exclusive,
                shared,
              );
          const merged = first || !rollback;
          if (merged && !personal) assert.equal(result[first ? 1 : 0].mediaRef, target);
          const state = await snapshot(db);
          const refs = (mine) =>
            state.history_items
              .filter((h) => (h.user_id === owner) === mine)
              .map((h) => h.media_ref)
              .sort();
          assert.deepEqual(refs(false), merged && !personal ? [target] : [target, source]);
          const expected = {
            upsert: [merged ? target : source],
            'writer first': rollback ? [] : [target],
            remove: rollback ? [target] : [],
            personal: rollback ? [source] : [],
            clear: [],
          }[action];
          assert.deepEqual(refs(true), expected);
          assert.equal(
            state.media_works.find((w) => w.media_ref === source).redirect_media_ref,
            merged && !personal ? target : null,
          );
          assert.deepEqual(
            (await db.query('select * from release_notification_checks order by media_ref')).rows,
            merged && !personal ? [checks[0]] : checks,
          );
          if (merged && !personal) {
            for (const [table, rows] of Object.entries(state))
              if (table !== 'media_works')
                assert.ok(
                  rows.every((r) => r.media_ref !== source),
                  table,
                );
          }
        });
      }
      for (const action of ['fresh', 'one', 'many', 'overlap', 'mapping']) {
        await scenario(action + ' ' + label, async (db, service) => {
          const registry = new MediaRegistryService(service);
          const fresh = { type: 'movie', title: 'Unique', ids: { tmdb: 812 } };
          const third = await registry.resolveOrCreate({
            type: 'movie',
            title: 'Third',
            ids: { kinopoisk: 811 },
          });
          const initial = action === 'fresh' ? fresh : bridge;
          const method = action === 'fresh' ? 'resolveOrCreate' : 'resolveOrMergeVerified';
          const leader = () => (rustWriter ? registry[method](initial) : rust(method, initial));
          const mappings = [{ sourceMediaRef: third.mediaRef, canonicalMediaRef: source }];
          const input = {
            fresh,
            one: { type: rollback ? 'series' : 'anime', ids: { tvdb: 17 }, title: 'One' },
            many: { type: 'anime', ids: { tvdb: 17, shikimori: 812 }, title: 'Many' },
            overlap: { type: 'movie', ids: { tvdb: 17, kinopoisk: 811 }, title: 'Overlap' },
          }[action];
          await db.query(
            "insert into media_work_aliases(namespace,value,media_ref) values ('shikimori','812',$1)",
            [target],
          );
          const follower = async () => {
            if (action === 'mapping')
              return rustWriter
                ? rust('canonicalizeUserMedia', { mappings, userId: owner })
                : canonicalizeUserMedia(service.db, mappings, owner);
            const name = action === 'overlap' ? 'resolveOrMergeVerified' : 'resolveOrCreate';
            try {
              return await (rustWriter ? rust(name, input) : registry[name](input));
            } catch (e) {
              if (e.getStatus?.() === 409) return { status: 409, message: e.message };
              throw e;
            }
          };
          const [before, after] = await race(
            db,
            'media_works',
            rollback,
            leader,
            follower,
            action === 'fresh' ? null : exclusive,
            action === 'fresh' ? 'alias' : action === 'one' ? shared : exclusive,
          );
          if (!rollback && action !== 'fresh') assert.equal(before.mediaRef, target);
          if (action === 'fresh') {
            if (!rollback) assert.deepEqual(after, before);
            assert.equal((await registry.resolve('tmdb:812')).mediaRef, after.mediaRef);
            assert.equal((await db.query('select * from media_works')).rowCount, 4);
          } else if (action === 'mapping')
            assert.deepEqual(after, [
              { ...mappings[0], canonicalMediaRef: rollback ? source : target },
            ]);
          else if (action === 'many' && rollback)
            assert.deepEqual(after, { status: 409, message: 'Conflicting media aliases' });
          else if (action === 'overlap') {
            assert.equal(after.mediaRef, third.mediaRef);
            for (const ref of [
              source,
              'tvdb:17',
              'imdb:tt1234567',
              ...(rollback ? [] : [target, 'aniList:42']),
            ])
              assert.equal((await registry.resolve(ref)).mediaRef, third.mediaRef);
            assert.deepEqual(
              (await new HistoryRepository(service).findByUserId(owner))
                .map((h) => h.mediaRef)
                .sort(),
              rollback ? [target, third.mediaRef].sort() : [third.mediaRef],
            );
          } else assert.equal(after.mediaRef, rollback ? source : target);
        });
      }
    }
    for (const action of ['first', 'reminder', 'empty'])
      await scenario('scheduler ' + action + ' rollback=' + rollback, async (db, service) => {
        const first = action === 'first';
        const reminder = action !== 'empty';
        const notified = [];
        const scheduler = new ReleaseNotificationsScheduler(
          service,
          null,
          { publicKey: 'unused' },
          {
            notify(id) {
              notified.push(id);
            },
            async showNotice() {
              return false;
            },
          },
        );
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(
          new Date(),
        );
        const check = () =>
          scheduler.recordCheck(
            source,
            reminder ? { type: 'movie', title: 'race', date } : undefined,
          );
        if (first)
          await race(db, 'release_notification_checks', rollback, check, merge, shared, exclusive);
        else await race(db, 'media_works', rollback, merge, check, exclusive, shared);
        const sent = reminder && (first ? !rollback : rollback);
        assert.equal(notified.length, sent ? 2 : 0);
        assert.deepEqual(
          (
            await db.query("select media_ref from release_notifications where title='race'")
          ).rows.map((r) => r.media_ref),
          sent ? Array(2).fill(first ? target : source) : [],
        );
        assert.deepEqual(
          (await db.query('select media_ref from release_notification_checks')).rows,
          !first && rollback ? [{ media_ref: source }] : [],
        );
      });
  }
  console.log(count + ' mixed races passed.');
};

module.exports.race = race;
module.exports.waiting = waiting;
