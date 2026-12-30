const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
module.exports = async ({ db, call, devices, session, trace, pilot, messages }) => {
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

  const review = 'review_10000000-0000-4000-8000-000000000001';
  await db.query(
    "insert into reviews(review_id,user_id,media_ref,title,body) values($1,$2,$3,'Title',repeat('x',30))",
    [review, a, work(1)],
  );
  const path = '/media-comments/notifications/replies';
  const inbox = () => web.apiRequest(path, { credentials: 'include' });
  const read = (id) => () =>
    web.apiRequest(path + (id ? '/' + id : '') + '/read', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-YaneMedia-CSRF': '1' },
    });
  const list =
    (cursor = null, key = work(1)) =>
    () =>
      web.getMediaComments(key, cursor, 1);
  const post =
    (body, parent, key = work(1)) =>
    () =>
      web.createMediaComment(key, body, parent);
  const page =
    (cursor = null, after) =>
    () =>
      web.getReviewComments(review, cursor, 1, after);
  const publish = (body) => () => web.createReviewComment(review, body);
  const missing = { code: 'COMMENT_NOT_FOUND' };
  const state = async () =>
    (
      await db.query(`select
 (select jsonb_agg(c order by comment_id) from review_comments c) reviews,
 (select jsonb_agg(c order by comment_id) from media_comments c) media,
 (select jsonb_agg(n order by comment_id) from comment_reply_notifications n) notices`)
    ).rows;
  const check = async (device, status, action, options = {}) => {
    const before = status >= 400 ? await state() : null;
    const result = await call(device, status, action, options);
    if (before) assert.deepEqual(await state(), before);
    return result;
  };
  await db.query('update users set email_verified_at=null where id=$1', [a]);
  await check('a', 401, inbox);
  await check('a', 401, publish('unverified'));
  await check('a', 401, post('unverified'));
  await db.query('update users set email_verified_at=now() where id=$1', [a]);
  const root = await check('a', 201, post('  Root  \t text\r\n \n\n line  '));
  assert.equal(root.body, 'Root text\n\nline');
  const reply = await check('b', 201, post('Reply', root.commentId));
  const hide = async (hidden) =>
    db.query('update media_comments set publication_state=$1 where comment_id=$2', [
      hidden ? 'moderation_hidden' : 'published',
      root.commentId,
    ]);
  await hide(true);
  assert.deepEqual((await check('guest', 200, list())).items, []);
  await check('a', 404, post('Hidden', reply.commentId), missing);
  await hide(false);
  await check('b', 400, publish('bad\0text'));
  const invalid = { code: 'CURSOR_INVALID' };

  const guest = (action, status = 200, opts) => check('guest', status, action, opts);
  await guest(inbox, 401);
  await guest(read(), 401);
  await guest(read(reply.commentId), 401);
  await guest(post('denied'), 401);
  await guest(publish('denied'), 401);
  await guest(list(null, 'bad'), 400);
  await guest(list(null, work(9)), 404);
  await guest(list('bad'), 400, invalid);
  await guest(page('bad', 'bad'), 400);
  await guest(() => web.getMediaComments(work(1), null, 51), 400);
  await check('b', 403, read(), { noCsrf: true });
  await check('b', 403, read(reply.commentId), { cross: true });
  await check('a', 403, post('csrf'), { noCsrf: true });
  await check('a', 403, publish('csrf'), { cross: true });
  await check('a', 404, post('wrong', root.commentId, work(2)), missing);
  await check('a', 400, post('<tag>'));
  const nested = await check('a', 201, post('📚'.repeat(2000), reply.commentId));
  assert.equal(nested.parentCommentId, root.commentId);
  assert.equal((await check('b', 200, inbox)).items[0].preview, '📚'.repeat(160));
  await check('a', 204, read(nested.commentId));
  assert.equal((await check('b', 200, inbox)).count, 1);
  await check('b', 204, read(nested.commentId));
  await check('b', 204, read(nested.commentId));
  assert.equal((await check('b', 200, inbox)).count, 0);
  await db.query('insert into user_blocks(blocker_id,blocked_id) values($1,$2)', [a, b]);
  assert.equal((await check('a', 200, inbox)).count, 0);
  await check('b', 201, post('blocked', root.commentId));
  await db.query('delete from user_blocks where blocker_id=$1', [a]);
  await check('a', 201, post('self', root.commentId));
  assert.equal((await check('a', 200, inbox)).count, 1);
  await hide(true);
  assert.equal((await check('a', 200, inbox)).count, 0);
  await hide(false);
  await check('a', 204, read());
  await check('a', 204, read());
  assert.equal((await check('a', 200, inbox)).count, 0);
  const empty = await guest(page());
  assert(empty.newerCursor);
  const first = await check('b', 201, publish('First'));
  await check('a', 201, publish('Second'));
  const snapshot = await guest(page(null, empty.newerCursor));
  await check('a', 201, publish('Third'));
  const last = await guest(page(snapshot.nextCursor));
  assert.equal(last.nextCursor, null);
  assert.equal(last.items[0].body, 'Second');
  assert.equal((await guest(page(null, last.newerCursor))).items[0].body, 'Third');
  for (const direct of [false, true]) {
    const m = await check('a', 200, list(), { direct });
    assert.equal(
      (await check('b', 200, list(m.nextCursor), { direct: !direct })).items[0].commentId,
      reply.commentId,
    );
    await guest(list(m.nextCursor, work(2)), 400, invalid);
    await guest(page(m.nextCursor), 400, invalid);
    const r = await check('b', 200, page(), { direct });
    assert.equal(
      (await check('a', 200, page(r.nextCursor), { direct: !direct })).items[0].body,
      'Second',
    );
    assert.deepEqual(
      (await check('a', 200, page(null, r.newerCursor), { direct: !direct })).items,
      [],
    );
    await guest(page(r.newerCursor), 400, invalid);
    await guest(page(null, r.nextCursor), 400, invalid);
  }
  await db.query("update reviews set publication_state='moderation_hidden' where review_id=$1", [
    review,
  ]);
  await guest(page(), 404, { code: 'REVIEW_NOT_FOUND' });
  await check('a', 404, publish('hidden'), { code: 'REVIEW_NOT_FOUND' });
  await db.query("update reviews set publication_state='published' where review_id=$1", [review]);
  await check('b', 404, () => web.deleteReviewComment(reply.commentId), missing);
  await check('b', 400, () => web.deleteMediaComment(first.commentId));
  for (const [item, update, remove, create] of [
    [first, web.updateReviewComment, web.deleteReviewComment, publish],
    [reply, web.updateMediaComment, web.deleteMediaComment, post],
  ]) {
    const patch = () => update(item.commentId, 'Edited', item.updatedAt);
    const del = () => remove(item.commentId);
    for (const action of [patch, del]) {
      await guest(action, 401);
      await check('a', 403, action);
      await check('b', 403, action, { noCsrf: true });
    }
    await db.query(
      "update users set posting_restricted_until=now()+interval '1 hour' where id=$1",
      [b],
    );
    await check('b', 403, patch, { code: 'POSTING_RESTRICTED' });
    await check('b', 403, create('restricted'), { code: 'POSTING_RESTRICTED' });
    await db.query('update users set posting_restricted_until=null where id=$1', [b]);
    const edit = await check('b', 200, patch);
    assert(Date.parse(edit.updatedAt) > Date.parse(item.updatedAt));
    await check('b', 409, patch, { code: 'EDIT_CONFLICT' });
    assert.deepEqual(
      await check('b', 200, () => update(item.commentId, 'Edited', edit.updatedAt)),
      edit,
    );
    if (item === reply) {
      await check('a', 204, () => web.deleteMediaComment(root.commentId));
      const stub = (await check('a', 200, list())).items[0];
      assert(stub.deleted && !stub.body && stub.author.state === 'deleted');
      await check('a', 404, post('Deleted', root.commentId), missing);
    }
    await check('b', 204, del);
    await check('b', 204, del);
    await check('b', 404, patch, missing);
  }
  assert.deepEqual(
    messages.filter((m) => m.reply),
    [
      { user: a, reply: reply.commentId },
      { user: b, reply: nested.commentId },
    ],
  );
  // Separate address so the same minute covers every bucket on both owners.
  const { Agent } = require('undici');
  const dispatcher = new Agent({ localAddress: '127.0.0.3' });
  try {
    for (const [item, update, remove, create] of [
      [first, web.updateReviewComment, web.deleteReviewComment, publish],
      [reply, web.updateMediaComment, web.deleteMediaComment, post],
    ]) {
      const patch = () => update(item.commentId, 'Retry', item.updatedAt);
      const del = () => remove(item.commentId);
      for (let i = 0; i < 10; i++) {
        await check('b', 404, patch, { dispatcher, ...missing });
        await check('b', 204, del, { dispatcher });
        const result = await check('b', 201, create('repeat'), { dispatcher });
        assert.equal(result.createdAt, result.updatedAt);
      }
      for (const action of [patch, del, create('repeat')])
        await check('b', 429, action, { dispatcher });
    }
  } finally {
    await dispatcher.close();
  }
  for (const table of ['media_comments', 'review_comments']) {
    assert.equal(
      (
        await db.query(
          'select count(distinct comment_id)::int as n from ' + table + " where body='repeat'",
        )
      ).rows[0].n,
      10,
    );
  }
  const target = (
    await db.query("select comment_id from media_comments where body='repeat' limit 1")
  ).rows[0].comment_id;
  await db.query(
    `with replies as (
 insert into media_comments(media_ref,parent_comment_id,user_id,body,created_at)
 select $1,$2,$3,'message '||i,'2025-01-01'::timestamptz+i*interval '1 second' from generate_series(1,51) i returning comment_id)
 insert into comment_reply_notifications select comment_id,$2,$4 from replies`,
    [work(1), target, a, b],
  );
  const many = await check('b', 200, inbox);
  assert.equal(many.count, 51);
  assert.equal(many.items.length, 50);
  assert.equal(many.items[0].preview, 'message 51');
  await check('b', 204, read());
  assert.equal((await check('b', 200, inbox)).count, 0);
  // The database can store finer precision than the public ISO timestamps.
  const microReview = review.slice(0, -1) + '2';
  await db.query(
    "insert into reviews(review_id,user_id,media_ref,title,body) values($1,$2,$3,'Micro',repeat('x',30))",
    [microReview, a, work(3)],
  );
  for (const media of [true, false]) {
    const seed = media
      ? 'insert into media_comments(media_ref,comment_id,body,created_at)'
      : 'insert into review_comments(review_id,comment_id,body,created_at)';
    const id = (n) => (media ? 'media_' : '') + 'comment_00000000-0000-4000-8000-00000000000' + n;
    const get = (cursor = null, after) =>
      media ? list(cursor, work(3)) : () => web.getReviewComments(microReview, cursor, 1, after);
    const key = media ? work(3) : microReview;
    await db.query(seed + " values($1,$2,'earlier','2025-01-01 00:00:00.123456Z')", [key, id(2)]);
    const initial = await guest(get());
    assert.equal(initial.items[0]?.body, 'earlier');
    await db.query(seed + " values($1,$2,'later','2025-01-01 00:00:00.123789Z')", [key, id(1)]);
    for (const direct of [true, false]) {
      const first = await guest(get(), 200, { direct });
      assert(first.nextCursor);
      const second = await guest(get(first.nextCursor), 200, { direct: !direct });
      assert.equal(second.items[0]?.body, 'later');
      assert.equal(second.nextCursor, null);
    }
    if (!media) assert.equal((await guest(get(null, initial.newerCursor))).items[0]?.body, 'later');
  }
  await races(db, call, pilot, a, b, messages);
  const ids = new Map();
  for (const r of trace) {
    if (r.body?.data?.nextCursor) r.body.data.nextCursor = 'signed';
    if (r.body?.data?.newerCursor) r.body.data.newerCursor = 'newer';
    r.query = r.query.replace(/(cursor|after)=[^&]{10,}/g, '$1=signed');
  }
  return JSON.parse(
    JSON.stringify(trace).replace(
      /(?:media_)?comment_[a-f0-9-]{36}|\d{4}-\d\d-\d\dT[\d:.]+Z/g,
      (v) => {
        if (!ids.has(v)) ids.set(v, 'value' + ids.size);
        return ids.get(v);
      },
    ),
  );
};
async function races(db, call, pilot, a, b, messages) {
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
        for (const rollback of [true, false]) {
          await db.query('delete from media_comments where media_ref=any($1)', [[source, target]]);
          await db.query('update media_works set redirect_media_ref=null where media_ref=$1', [
            source,
          ]);
          await db.query(
            "update media_work_aliases set media_ref=$1 where namespace='imdb' and value='tt0000002'",
            [source],
          );
          const parent = (
            await db.query(
              "insert into media_comments(media_ref,user_id,body) values($1,$2,'root') returning comment_id",
              [source, a],
            )
          ).rows[0].comment_id;
          await db.query(
            "insert into media_comments(media_ref,user_id,body,deleted_at,publication_state) values($1,$2,'gone',now(),'published'),($1,$2,'hidden',null,'moderation_hidden')",
            [source, a],
          );
          const events = messages.filter((m) => m.reply).length;
          const created = first ? !rollback : rollback;
          const write = async () => {
            const item = await call(
              'b',
              created ? 201 : first ? 500 : 404,
              () => web.createMediaComment(source, 'race', parent),
              options,
            );
            return created ? item : first ? { status: 500, message: 'fixture failure' } : 404;
          };
          const results = first
            ? await race(db, 'media_comments', rollback, write, merge, null, 'row')
            : await race(db, 'media_works', rollback, merge, write, 'ExclusiveLock', 'row');
          await db.query('drop function gate() cascade');
          const merged = first || !rollback;
          const rows = (
            await db.query('select * from media_comments where media_ref=any($1)', [
              [source, target],
            ])
          ).rows;
          assert.equal(rows.length, created ? 4 : 3);
          assert(rows.every((r) => r.media_ref === (merged ? target : source)));
          const notifications = (
            await db.query(
              "select n.* from comment_reply_notifications n join media_comments c using(comment_id) where c.body='race'",
            )
          ).rows;
          const expected = [];
          if (created) {
            const id = results[first ? 0 : 1].commentId;
            assert.equal(rows.find((r) => r.comment_id === id).parent_comment_id, parent);
            expected.push({ comment_id: id, target_id: parent, recipient_id: a });
            const inbox = await call(
              'a',
              200,
              () =>
                web.apiRequest('/media-comments/notifications/replies', { credentials: 'include' }),
              options,
            );
            assert.equal(inbox.items[0].slug, merged ? 'old-six' : 'south');
          }
          assert.deepEqual(notifications, expected);
          assert.deepEqual(
            messages.filter((m) => m.reply).slice(events),
            expected.map((n) => ({ user: a, reply: n.comment_id })),
          );
        }
    });
  } finally {
    await dispatcher.close();
  }
  console.log(db.database, '4 mixed discussion races passed');
}
