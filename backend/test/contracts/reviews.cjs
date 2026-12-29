const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
const id = (n) => 'review_10000000-0000-4000-8000-00000000000' + n;
const draft = {
  title: '  A   title ',
  body: '  A long review\r\nwith a spoiler! ',
  isSpoiler: true,
};
const missing = { code: 'REVIEW_NOT_FOUND' };
module.exports = async ({ db, call, devices, session, trace, pilot, http, base }) => {
  const owners = {};
  for (const device of ['a', 'b']) {
    const token = generateToken();
    devices[device][session] = token;
    const user = (
      await db.query(
        'insert into users(handle,display_name,role,email,email_verified_at) values($1,$1,$2,$3,now()) returning id',
        ['pilot_' + device, device === 'a' ? 'admin' : 'user', device + '@example.org'],
      )
    ).rows[0].id;
    owners[device] = user;
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), user],
    );
  }
  const { a, b } = owners;
  const date = '2026-01-01T00:00:00.123Z';
  for (const [n, user, key] of [
    [1, a, 1],
    [2, b, 1],
    [3, null, 1],
    [4, a, 2],
    [5, a, 3],
  ]) {
    await db.query(
      "insert into reviews(review_id,user_id,media_ref,title,body,is_spoiler,created_at,updated_at) values($1,$2,$3,$4,repeat('📚',290),$5,$6,$6)",
      [id(n), user, work(key), 'Title ' + n, n === 1, date],
    );
  }
  // Loading the first card registers an alias and retires the older review.
  await db.query(
    "insert into reviews(review_id,user_id,media_ref,title,body,updated_at) values($1,$2,$3,'Retired',repeat('x',25),'2020-01-01')",
    [id(9), a, work(5)],
  );
  const retired = () =>
    web.updateReview(id(9), { title: 'Retired', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
  await call('a', 404, retired, { ...missing, merge: true });
  await call('guest', 404, () => web.getReview(id(9)), missing);
  assert.deepEqual(
    (
      await db.query(
        'select media_ref,deleted_at is not null as retired from reviews where review_id=$1',
        [id(9)],
      )
    ).rows,
    [{ media_ref: work(1), retired: true }],
  );
  await call('a', 404, () => web.getOwnReview(id(9)), missing);
  await call('a', 200, () => web.getOwnReview(id(1)));
  await call('a', 400, () => web.updateReview(id(1), { title: null, expectedUpdatedAt: date }));
  await db.query('insert into ratings(user_id,media_ref,value) values($1,$3,8),($2,$3,5)', [
    a,
    b,
    work(1),
  ]);
  await db.query(
    "insert into review_comments(user_id,review_id,body,publication_state) values($1,$2,'Visible','published'),($1,$2,'Hidden','moderation_hidden')",
    [b, id(1)],
  );
  const get = (action, status = 200, opts = {}) => call('guest', status, action, opts);
  const content = () => web.getReviewContent(id(1));
  const detail = () => web.getReview(id(1));
  const own = () => web.getOwnReviewForMedia(work(1));
  const profile =
    (cursor = null, handle = 'PILOT_A') =>
    () =>
      web.getProfileReviews(handle, cursor, 1);
  const media =
    (sort = 'new', cursor = null, key = work(1)) =>
    () =>
      web.getMediaReviews(key, sort, cursor, 1);
  const invalid = { code: 'CURSOR_INVALID' };
  assert.equal((await get(detail)).body, null);
  assert.equal((await get(detail)).commentCount, 1);
  assert.equal(await get(content), '📚'.repeat(290));
  assert.equal((await call('a', 200, own)).body, '📚'.repeat(290));
  assert.equal(await call('b', 200, () => web.getOwnReviewForMedia(work(3))), null);
  await call('b', 404, () => web.getOwnReview(id(1)), missing);
  await call('a', 200, detail);
  await call('b', 200, detail);
  await get(() => web.getReview('bad'), 400);
  await get(() => web.getMediaReviews(work(1), 'new', null, 51), 400);
  await get(() => web.getOwnReviews(null, 100), 401);
  await db.query('update users set email_verified_at=null where id=$1', [b]);
  await call('b', 401, own);
  assert.equal((await call('b', 200, detail)).viewerActions.canReport, false);
  await db.query('update users set email_verified_at=now() where id=$1', [b]);
  await get(profile(null, 'admin'), 404, { code: 'PROFILE_NOT_FOUND' });
  for (const action of [own, () => web.getOwnReview(id(1)), () => web.getOwnReviews(null, 1)])
    await get(action, 401);
  for (const direct of [true, false]) {
    for (const ownList of [false, true]) {
      const page = ownList
        ? (cursor = null) =>
            () =>
              web.getOwnReviews(cursor, 1)
        : profile;
      const first = await call('a', 200, page(), { direct });
      const second = await call('a', 200, page(first.nextCursor), { direct: !direct });
      const third = await call('a', 200, page(second.nextCursor), { direct });
      assert.deepEqual(
        [first, second, third].map((p) => p.items[0].reviewId),
        [id(5), id(4), id(1)],
      );
      assert.equal(third.nextCursor, null);
      await get(profile(first.nextCursor, 'pilot_b'), 400, invalid);
      const other = ownList
        ? profile(first.nextCursor)
        : () => web.getOwnReviews(first.nextCursor, 1);
      await call('a', 400, other, { ...invalid, direct: !direct });
    }
  }
  for (const [sort, order] of [
    ['new', [3, 2, 1]],
    ['updated', [3, 2, 1]],
    ['rating-high', [1, 2, 3]],
    ['rating-low', [2, 1, 3]],
  ]) {
    for (const direct of [true, false]) {
      const first = await get(media(sort), 200, { direct });
      const second = await get(media(sort, first.nextCursor), 200, { direct: !direct });
      const third = await get(media(sort, second.nextCursor), 200, { direct });
      assert.deepEqual(
        [first, second, third].map((p) => p.items[0].reviewId),
        order.map(id),
      );
      assert.equal(third.nextCursor, null);
      await get(media(sort, first.nextCursor, work(2)), 400, invalid);
    }
  }
  const ranked = (await get(media('rating-high'))).nextCursor;
  await db.query('update ratings set value=10 where user_id=$1', [b]);
  const changed = (await get(media('rating-high', ranked))).items[0];
  assert.equal(changed.reviewId, id(2));
  assert.equal(changed.rating, 10);
  await db.query("update review_list_snapshots set expires_at=now()-interval '1 second'");
  await get(media('rating-high', ranked), 400, invalid);
  const saved = (await get(media())).nextCursor;
  await get(media('updated', saved), 400, invalid);
  await get(media('new', saved + 'x'), 400, invalid);
  await get(media('bad'), 400);
  await db.query(
    "update reviews set publication_state='moderation_hidden' where review_id=any($1)",
    [[id(1), id(2)]],
  );
  assert.deepEqual((await get(media('new', saved))).items, []);
  await get(content, 404, missing);
  await call('a', 404, detail, missing);
  assert.equal((await call('a', 200, own)).publicationState, 'moderation-hidden');
  assert.equal((await call('a', 200, () => web.getOwnReviews(null, 10))).items.length, 3);
  assert.equal((await get(() => web.getProfileReviews('pilot_a', null, 10))).items.length, 2);
  const create = () => web.createReview(work(4), draft);
  const patch = () => web.updateReview(id(1), { title: 'Edited', expectedUpdatedAt: date });
  const remove = () => web.deleteReview(id(1));
  const duplicate = { code: 'REVIEW_ALREADY_EXISTS' };
  const restricted = { code: 'POSTING_RESTRICTED' };
  for (const action of [create, patch, remove]) {
    await get(action, 401);
    await call('a', 403, action, { noCsrf: true });
    await call('a', 403, action, { cross: true });
  }
  await call('a', 400, () =>
    web.updateReview(id(1), { body: 'abc\0'.repeat(10), expectedUpdatedAt: date }),
  );
  await call('b', 403, patch);
  await call('b', 403, remove);
  await call('a', 409, () => web.createReview(work(5), draft), duplicate);
  await call('a', 400, () => web.createReview(work(4), { ...draft, title: '<html>' }));
  await call('a', 400, () => web.createReview(work(4), { ...draft, title: '❤️'.repeat(61) }));
  await call('a', 400, () => web.createReview(work(4), { ...draft, private: true }));
  await db.query("update users set posting_restricted_until=now()+interval '1 day' where id=$1", [
    a,
  ]);
  await call('a', 403, create, restricted);
  await call('a', 403, patch, restricted);
  await db.query('update users set posting_restricted_until=null where id=$1', [a]);
  const edited = await call('a', 200, patch);
  assert.equal(edited.viewerActions.canComment, false);
  assert(Date.parse(edited.updatedAt) > Date.parse(date));
  await call('a', 409, patch, { code: 'EDIT_CONFLICT' });
  assert.deepEqual(
    await call('a', 200, () =>
      web.updateReview(id(1), { title: 'Edited', expectedUpdatedAt: edited.updatedAt }),
    ),
    edited,
  );
  await db.query("update reviews set publication_state='published' where review_id=$1", [id(1)]);
  assert.equal((await get(detail)).title, 'Edited');
  await call('a', 204, remove);
  await call('a', 204, remove);
  await get(content, 404, missing);
  await get(detail, 404, missing);
  assert.equal(await call('a', 200, own), null);
  assert.equal(
    (await db.query('select value from ratings where user_id=$1', [a])).rows[0].value,
    8,
  );
  const created = await call('a', 201, create);
  assert.equal(created.title, 'A title');
  assert.equal(created.body, null);
  assert.equal(created.createdAt, created.updatedAt);
  assert.equal(
    await get(() => web.getReviewContent(created.reviewId)),
    'A long review\nwith a spoiler!',
  );
  await call('a', 409, create, duplicate);
  const retry = () => web.createReview(work(5), { ...draft, body: '❤️'.repeat(10) });
  const replacement = await call('a', 201, retry);
  assert.equal(replacement.media.mediaRef, work(1));
  assert.equal(replacement.rating, 8);
  assert.notEqual(replacement.reviewId, id(1));
  assert.equal(replacement.createdAt, replacement.updatedAt);
  await get(content, 404, missing);
  assert.equal((await call('a', 200, own, { direct: true })).reviewId, replacement.reviewId);
  await call('a', 409, retry, duplicate);
  const version = new Map([
    [created.reviewId, 'new'],
    [replacement.reviewId, 'replacement'],
    [replacement.updatedAt, 'recreated'],
    [created.updatedAt, 'created'],
    [edited.updatedAt, 'edited'],
  ]);
  for (const [action, method, status, opts] of [
    [create, 'POST', 409, duplicate],
    [patch, 'PATCH', 409, { code: 'EDIT_CONFLICT' }],
    [remove, 'DELETE', 204, {}],
  ]) {
    const fill =
      method === 'PATCH'
        ? () =>
            web.updateReview(id(4), { title: 'x', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' })
        : action;
    for (let i = trace.filter((r) => r.method === method && r.limit === '10').length; i < 10; i++)
      await call('a', status, fill, opts);
    await call('a', 429, fill);
  }
  const { Agent } = require('undici');
  const dispatcher = new Agent({ localAddress: '127.0.0.3' });
  try {
    for (let i = 0; i < 60; i++)
      await get(profile(null, 'pilot_b'), 200, { dispatcher, difference: true });
    await get(profile(), 429, { dispatcher });
    const post = () =>
      http(base + '/media/' + work(4) + '/reviews', {
        method: 'POST',
        dispatcher,
        headers: {
          Cookie: session + '=' + devices.b[session],
          'X-YaneMedia-CSRF': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(draft),
      });
    const pair = await Promise.all([post(), post()]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
    const winner = (await pair.find((r) => r.status === 201).json()).data;
    assert.equal((await pair.find((r) => r.status === 409).json()).error.code, duplicate.code);
    const active = await db.query(
      'select review_id from reviews where user_id=$1 and media_ref=$2 and deleted_at is null',
      [b, work(4)],
    );
    assert.deepEqual(active.rows, [{ review_id: winner.reviewId }]);
  } finally {
    await dispatcher.close();
  }
  await races(db, call, pilot, a, b);
  for (const r of trace) {
    if (r.body?.data?.nextCursor) r.body.data.nextCursor = 'signed';
    r.query = r.query.replace(/cursor=[^&]+/, 'cursor=signed');
  }
  return JSON.parse(
    JSON.stringify(trace, (k, v) => {
      return version.get(v) ?? (k === 'path' ? v.replace(created.reviewId, 'new') : v);
    }),
  );
};
async function races(db, call, pilot, a, b) {
  const { Agent } = require('undici');
  const { drizzle } = require('drizzle-orm/node-postgres');
  const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
  const { connected } = require('./postgres.cjs');
  const { race } = require('./mixed.cjs');
  const { callRust } = require('./registry.cjs');
  const source = work(2),
    target = work(6);
  const dispatcher = new Agent({ localAddress: '127.0.0.2' });
  const options = { dispatcher, difference: true };
  await db.query(
    "insert into media_works(media_ref,type,slug,created_at) values ($1,'movie','old-six','2001-01-01')",
    [target],
  );
  await db.query(
    "insert into media_work_aliases(namespace,value,media_ref) values ('tmdb','76543',$1)",
    [target],
  );
  try {
    await connected(db.database, async (client) => {
      const registry = new MediaRegistryService({ db: drizzle(client) });
      const bridge = { type: 'movie', title: 'South', ids: { tmdb: 76543, imdb: 'tt0000002' } };
      const merge = () =>
        pilot
          ? registry.resolveOrMergeVerified(bridge)
          : callRust(bridge, 'resolveOrMergeVerified', db.database);
      for (const first of [true, false])
        for (const rollback of [true, false])
          for (const method of ['update', 'delete', 'create']) {
            await db.query('delete from reviews where media_ref=any($1)', [[source, target]]);
            await db.query('update media_works set redirect_media_ref=null where media_ref=$1', [
              source,
            ]);
            await db.query(
              "update media_work_aliases set media_ref=$1 where namespace='imdb' and value='tt0000002'",
              [source],
            );
            const seed = async (n, user, key, date) =>
              db.query(
                "insert into reviews(review_id,user_id,media_ref,title,body,updated_at) values($1,$2,$3,'Original',repeat('a',30),$4)",
                [id(n), user, key, date],
              );
            await seed(6, a, source, '2025-01-01');
            await seed(7, a, target, '2024-01-01');
            const expectedUpdatedAt = '2026-01-01T00:00:00.000Z';
            if (method !== 'create') await seed(8, b, source, expectedUpdatedAt);
            const write = async () => {
              const fail = first && rollback;
              const action = () =>
                method === 'create'
                  ? web.createReview(source, draft)
                  : method === 'update'
                    ? web.updateReview(id(8), { title: 'Changed', expectedUpdatedAt })
                    : web.deleteReview(id(8));
              const result = await call(
                'b',
                fail ? 500 : method === 'create' ? 201 : method === 'update' ? 200 : 204,
                action,
                options,
              );
              if (fail) return { status: 500, message: 'fixture failure' };
              if (method === 'create')
                assert.equal(result.media.mediaRef, !first && !rollback ? target : source);
              return result;
            };
            if (first)
              await race(db, 'reviews', rollback, write, merge, 'ShareLock', 'ExclusiveLock');
            else
              await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'ShareLock');
            await db.query('drop function gate() cascade');
            const merged = first || !rollback;
            const final = merged ? target : source;
            const active = (
              await db.query(
                'select media_ref,title from reviews where media_ref=any($1) and user_id=$2 and deleted_at is null',
                [[source, target], b],
              )
            ).rows;
            const failed = first && rollback;
            assert.deepEqual(
              active,
              failed
                ? method === 'create'
                  ? []
                  : [{ media_ref: final, title: 'Original' }]
                : method === 'delete'
                  ? []
                  : [{ media_ref: final, title: method === 'update' ? 'Changed' : 'A title' }],
            );
            if (merged) {
              assert.equal(
                (await call('a', 200, () => web.getOwnReviewForMedia(source), options)).reviewId,
                id(6),
              );
              assert.equal(
                (await call('guest', 200, () => web.getReview(id(6)), options)).media.mediaRef,
                target,
              );
              await call('guest', 404, () => web.getReviewContent(id(7)), {
                ...options,
                ...missing,
              });
            }
          }
    });
  } finally {
    await dispatcher.close();
  }
  console.log(db.database, '12 mixed review races passed');
}
