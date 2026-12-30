const assert = require('node:assert/strict');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
module.exports = async ({
  db,
  call,
  devices,
  session,
  trace,
  pilot,
  http,
  base,
  proxy,
  origin,
}) => {
  const owners = {};
  for (const device of ['a', 'b', 'c']) {
    devices[device] = {};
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
  const reviewId = 'review_10000000-0000-4000-8000-000000000001';
  const review = { type: 'review', reviewId };
  const create =
    (target, note = 'fixture') =>
    () =>
      web.createReport(target, 'other', note);
  await db.query(
    "insert into reviews(review_id,user_id,media_ref,title,body) values($1,$2,$3,'Title',repeat('x',30))",
    [reviewId, b, work(1)],
  );

  const { Agent } = require('undici');
  const agents = [2, 3, 4].map((n) => new Agent({ localAddress: '127.0.0.' + n }));
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const state = () =>
    rows(`select
 (select jsonb_agg(r order by report_id) from content_reports r) reports,
 (select jsonb_agg(r order by review_id) from reviews r) reviews,
 (select jsonb_agg(c order by comment_id) from review_comments c) comments,
 (select jsonb_agg(c order by comment_id) from media_comments c) media,
 (select jsonb_agg(c order by comment_id) from comment_reply_notifications c) notices`);
  const check = async (device, status, action, opts = {}) => {
    const before = status >= 400 ? await state() : null;
    const result = await call(device, status, action, opts);
    if (before) assert.deepEqual(await state(), before);
    return result;
  };
  const admin = (status, action, opts) => check('a', status, action, opts);
  const get = (path) => () => web.apiRequest(path, { credentials: 'include' });
  const queue = () => web.getAdminReports('open', null);
  const hidden = () => web.getHiddenPublications(0);
  const events = () => web.getModerationEvents(0);
  const decide = (id, action) => () =>
    web.decideAdminReport(id, action, '  Test  \r\n  decision  ');
  const change =
    (target, action = 'hide', decision = 'Reason') =>
    () =>
      web.moderateContent({ target, action, decision });
  const comment = { type: 'comment', commentId: 'comment_20000000-0000-4000-8000-000000000001' };
  const root = { type: 'comment', commentId: 'media_comment_30000000-0000-4000-8000-000000000001' };
  const reply = { ...root, commentId: root.commentId.slice(0, -1) + '2' };
  await db.query(
    "insert into review_comments(comment_id,user_id,review_id,body) values($1,$2,$3,'Comment')",
    [comment.commentId, b, reviewId],
  );
  await db.query(
    "insert into media_comments(comment_id,user_id,media_ref,body,parent_comment_id) values($1,$2,$3,'Root',null),($4,$5,$3,'Reply',$1)",
    [root.commentId, b, work(1), reply.commentId, owners.c],
  );
  await db.query(
    'insert into comment_reply_notifications(comment_id,target_id,recipient_id) values($1,$2,$3)',
    [reply.commentId, root.commentId, b],
  );
  try {
    await admin(400, create(review, 'bad\0note'));
    await db.query('update users set email_verified_at=null where id=$1', [b]);
    await check('b', 401, create(review));
    await db.query('update users set email_verified_at=now() where id=$1', [b]);
    for (const action of [
      queue,
      hidden,
      events,
      change(review),
      change(root),
      decide('bad', 'reject'),
    ]) {
      await check('guest', 401, action);
      await check('b', 403, action);
    }
    await check('guest', 401, web.getModerationInbox);
    await check('guest', 401, create(review));
    await admin(403, create(review), { noCsrf: true });
    await admin(403, change(review), { cross: true });
    await admin(403, decide('bad', 'resolve'), { noCsrf: true });
    await admin(400, change(review, 'hide', 'bad\0decision'));
    await admin(400, change(comment, 'restore', '<tag>'));
    await admin(400, decide('bad', 'reject'));
    for (const q of ['?status=bad', '?foo=1', '?limit=51', '?status=open&status=open'])
      await admin(400, get('/admin/reports' + q));
    await admin(400, () => web.getHiddenPublications(-1));
    await admin(400, () => web.getModerationEvents(100001));
    await admin(400, create({ ...review, field: 'bio' }));
    await admin(400, create(review, ''));
    await check('b', 403, create(review));
    const receipt = await admin(201, create(review, '  private   note  '));
    assert.equal(receipt.status, 'received');
    await admin(429, create(review));
    const other = { dispatcher: agents[0] };
    await admin(409, create(review), { ...other, code: 'REPORT_ALREADY_EXISTS' });
    const sibling = await check('c', 201, create(review), other);
    const profile = await admin(
      201,
      create({ type: 'profile', handle: ' PILOT_B ', field: 'bio' }),
      other,
    );
    const onComment = await admin(201, create(comment), other);
    const onMedia = await admin(201, create(reply), other);
    await db.query("update reviews set title='Edited' where review_id=$1", [reviewId]);
    // PostgreSQL can store two timestamps within a single v1 cursor millisecond.
    await db.query(
      `update content_reports set created_at='2026-01-01'::timestamptz
      + array_position($1::text[],report_id::text) * interval '100 microseconds'`,
      [[receipt, sibling, profile, onComment, onMedia].map((item) => item.reportId)],
    );
    const open = (await admin(200, queue)).items;
    assert.equal(open.length, 5);
    const first = open.at(-1);
    assert.equal(first.note, 'private note');
    assert.equal(first.snapshot.title, 'Title');
    assert.equal(first.preview.title, 'Edited');
    assert.equal(first.reporterUserId, a);
    assert.equal(open[2].target.userId, b);
    for (const direct of [true, false]) {
      const page = await admin(200, get('/admin/reports?limit=2'), { direct });
      const next = await admin(200, () => web.getAdminReports('open', page.nextCursor), {
        direct: !direct,
      });
      assert.deepEqual([...page.items, ...next.items], open);
      await admin(400, () => web.getAdminReports('all', page.nextCursor), {
        code: 'CURSOR_INVALID',
      });
    }
    await admin(404, decide(profile.reportId, 'hide-and-resolve'), { code: 'REPORT_NOT_FOUND' });
    await admin(204, decide(profile.reportId, 'reject'));
    await admin(404, decide(profile.reportId, 'resolve'), { code: 'REPORT_NOT_FOUND' });
    await admin(204, decide(onComment.reportId, 'resolve'));
    await admin(204, decide(onMedia.reportId, 'reject'));
    const counts = async (handle) => (await publicRead(() => web.getPublicProfile(handle))).counts;
    const discussion = () => web.getReviewComments(reviewId, null, 20);
    const detail = () => web.getReview(reviewId);
    const media = () => web.getMediaReviews(work(1), 'new', null, 20);
    const author = () => web.getProfileReviews('pilot_b', null, 20);
    const publicRead = (action) => check('guest', 200, action);
    for (const action of [media, author]) assert.equal((await publicRead(action)).items.length, 1);
    assert.equal((await counts('pilot_b')).comments, 2);
    await admin(204, change(comment));
    assert.equal((await counts('pilot_b')).comments, 1);
    assert.equal((await publicRead(detail)).commentCount, 0);
    assert.deepEqual((await publicRead(discussion)).items, []);
    await admin(204, change(comment, 'restore'));
    assert.equal((await publicRead(detail)).commentCount, 1);
    await admin(204, decide(receipt.reportId, 'hide-and-resolve'));
    await admin(409, decide(receipt.reportId, 'hide-and-resolve'), { code: 'RESOURCE_CONFLICT' });
    await admin(204, change(review));
    assert.equal((await admin(200, queue)).items.length, 0);
    assert.equal((await admin(200, () => web.getAdminReports('all', null))).items.length, 5);
    assert.equal((await admin(200, () => web.getAdminReports('rejected', null))).items.length, 2);
    const resolved = (await admin(200, () => web.getAdminReports('resolved', null))).items;
    for (const id of [receipt.reportId, sibling.reportId]) {
      const item = resolved.find((r) => r.reportId === id);
      assert.equal(item.decision, 'Test\ndecision');
      assert.equal(item.decidedByUserId, a);
      assert.equal(item.preview.visibility, 'moderation_hidden');
    }
    assert.equal((await counts('pilot_b')).reviews, 0);
    assert.equal((await counts('pilot_b')).comments, 1);
    assert.equal((await admin(200, hidden)).items[0].id, reviewId);
    for (const action of [detail, discussion, () => web.getReviewContent(reviewId)])
      await check('guest', 404, action, { code: 'REVIEW_NOT_FOUND' });
    for (const action of [media, author]) assert.deepEqual((await publicRead(action)).items, []);
    for (const action of [
      () => web.getOwnReview(reviewId),
      () => web.getOwnReviewForMedia(work(1)),
      async () => (await web.getOwnReviews(null, 20)).items[0],
    ])
      assert.equal((await check('b', 200, action)).publicationState, 'moderation-hidden');
    const more = { dispatcher: agents[1] };
    await admin(404, create(comment), { ...more, code: 'COMMENT_NOT_FOUND' });
    await admin(404, create(review), { ...more, code: 'REVIEW_NOT_FOUND' });
    const inbox = await check('b', 200, web.getModerationInbox);
    assert.equal(inbox.events.length, 3);
    assert(!JSON.stringify(inbox).match(/reportId|administrator|private note|reporterUserId/));
    const mine = await check('c', 200, web.getModerationInbox);
    assert.equal(mine.reports[0].status, 'resolved');
    assert(!('decision' in mine.reports[0]));
    await admin(204, change(review, 'restore'));
    assert.equal((await counts('pilot_b')).reviews, 1);
    assert.equal((await counts('pilot_b')).comments, 2);
    assert.equal((await publicRead(detail)).commentCount, 1);
    for (const action of [media, author]) assert.equal((await publicRead(action)).items.length, 1);
    const notices = get('/media-comments/notifications/replies');
    const thread = () => web.getMediaComments(work(1), null, 20);
    for (const target of [root, reply]) {
      await admin(204, change(target));
      assert.equal((await counts('pilot_c')).comments, 0);
      assert.equal((await publicRead(thread)).items.length, target === root ? 0 : 1);
      assert.equal((await check('b', 200, notices)).count, 0);
      await admin(404, create(reply), { ...more, code: 'COMMENT_NOT_FOUND' });
      await admin(204, change(target, 'restore'));
      assert.equal((await publicRead(thread)).items.length, 2);
      assert.equal((await check('b', 200, notices)).count, 1);
    }
    assert.deepEqual((await admin(200, hidden)).items, []);
    const audit = (await admin(200, events)).items;
    // Sibling report decisions share a timestamp and are ordered by random UUID.
    const stored = await rows('select id from moderation_events order by created_at desc,id desc');
    assert.deepEqual(
      audit.map((x) => x.id),
      stored.map((x) => x.id),
    );
    const decisions = trace
      .at(-1)
      .body.data.items.filter((e) => [receipt.reportId, sibling.reportId].includes(e.entityId));
    assert.equal(decisions.length, 2);
    assert.deepEqual(
      new Set(decisions.map((e) => e.entityId)),
      new Set([receipt.reportId, sibling.reportId]),
    );
    for (const e of decisions) e.entityId = 'sibling';
    assert.equal(audit.length, 13);
    assert(audit.every((e) => e.administrator === 'pilot_a'));
    assert.equal(audit.filter((e) => e.action === 'review_hide').length, 1);
    const extra = { dispatcher: agents[2] };
    for (const target of [
      { type: 'review', reviewId: null },
      { type: 'comment', commentId: null },
      { type: 'profile', handle: null },
    ]) {
      await admin(400, () => web.createReport(target, 'spam'), extra);
      assert.equal(trace.at(-1).body.error.message, 'Цель жалобы задана неверно');
    }
    const last = await admin(201, () => web.createReport(comment, 'spam'), more);
    await db.query('update review_comments set deleted_at=now() where comment_id=$1', [
      comment.commentId,
    ]);
    await admin(409, decide(last.reportId, 'hide-and-resolve'), { code: 'RESOURCE_CONFLICT' });
    await admin(404, change(comment), { code: 'COMMENT_NOT_FOUND' });
    await admin(204, decide(last.reportId, 'reject'));
    for (let i = 0; i < 30; i++) await admin(204, change(review, 'restore'), extra);
    await admin(429, change(review, 'restore'), extra);
    await admin(204, change(root, 'restore'), extra);
    await db.query(
      `insert into media_comments(user_id,media_ref,body,publication_state)
 select $1,$2,'Hidden','moderation_hidden' from generate_series(1,21)`,
      [a, work(1)],
    );
    assert.equal((await admin(200, hidden)).nextOffset, 20);
    assert.equal((await admin(200, () => web.getHiddenPublications(20))).items.length, 1);
    await db.query(
      `insert into moderation_events(action,entity_id,decision,created_at)
      select 'comment_hide', $1, 'archive ' || i, '2020-01-01'::timestamptz + interval '1 day' * i
      from generate_series(1,7) i`,
      [comment.commentId],
    );
    const older = await admin(200, () => web.getModerationEvents(20));
    assert.equal(older.items.length, 1);
    assert.equal(older.items[0].decision, 'archive 1');
    assert.equal(older.nextOffset, null);
    await races({
      db,
      rows,
      reviewId,
      a,
      b,
      http,
      base,
      other: pilot ? proxy : base,
      origin,
      cookie: session + '=' + devices.a[session],
    });
  } finally {
    await Promise.all(agents.map((x) => x.close()));
  }
  for (const r of trace) {
    if (r.body?.data?.nextCursor) r.body.data.nextCursor = 'signed';
    if (r.body?.data?.newerCursor) r.body.data.newerCursor = 'signed';
    r.query = r.query.replace(/cursor=[^&]+/g, 'cursor=signed');
  }
  const ids = new Map(Object.entries(owners).map(([k, v]) => [v, 'owner_' + k]));
  const normalized = JSON.parse(
    JSON.stringify(trace)
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'date')
      .replace(/[a-f0-9-]{36}/g, (v) => {
        if (!ids.has(v)) ids.set(v, 'id' + ids.size);
        return ids.get(v);
      }),
  );

  return normalized;
};

async function races({ db, rows, reviewId, a, b, http, base, other, origin, cookie }) {
  const { race } = require('./mixed.cjs');
  for (const first of [base, other])
    for (const rollback of [false, true]) {
      await db.query("update reviews set publication_state='published' where review_id=$1", [
        reviewId,
      ]);
      const [report, sibling] = await rows(
        `insert into content_reports(reporter_user_id,target_type,target_id,reason)
 values($1,'review',$3,'spam'),($2,'review',$3,'spam') returning report_id`,
        [a, b, reviewId],
      );
      const id = report.report_id;
      const audit = async () =>
        Number(
          (
            await rows(
              "select count(*) n from moderation_events where entity_id=$1 and action='review_hide'",
              [reviewId],
            )
          )[0].n,
        );
      const start = await audit();
      async function write(server, action, status) {
        const res = await http(server + '/admin/reports/' + id + '/' + action, {
          method: 'POST',
          headers: { cookie, origin, 'content-type': 'application/json', 'X-YaneMedia-CSRF': '1' },
          body: JSON.stringify({ decision: action }),
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(res.status, status);
        if (server !== base) assert.equal(res.headers.get('x-pilot-owner'), 'axum');
        if (status === 500) return { status, message: 'fixture failure' };
        if (status === 409) assert.equal((await res.json()).error.code, 'RESOURCE_CONFLICT');
      }
      await race(
        db,
        'content_reports',
        rollback,
        () => write(first, 'reject', rollback ? 500 : 204),
        () => write(first === base ? other : base, 'hide-and-resolve', rollback ? 204 : 409),
        null,
        'decision',
      );
      await db.query('drop function gate() cascade');
      const ids = [id, sibling.report_id];
      const reports = await rows(
        'select report_id,status,decision from content_reports where report_id=any($1)',
        [ids],
      );
      assert.equal(
        reports.find((r) => r.report_id === id).status,
        rollback ? 'resolved' : 'rejected',
      );
      assert.equal(reports.find((r) => r.report_id !== id).status, rollback ? 'resolved' : 'open');
      const events = await rows(
        'select action,decision from moderation_events where entity_id=any($1)',
        [ids],
      );
      assert.deepEqual(
        events,
        Array(rollback ? 2 : 1).fill(
          rollback
            ? { action: 'report_resolve', decision: 'hide-and-resolve' }
            : { action: 'report_reject', decision: 'reject' },
        ),
      );
      assert.equal(await audit(), start + Number(rollback));
      assert.equal(
        (await rows('select publication_state from reviews where review_id=$1', [reviewId]))[0]
          .publication_state,
        rollback ? 'moderation_hidden' : 'published',
      );
      await db.query('delete from content_reports where report_id=any($1)', [ids]);
    }
  console.log(db.database, '4 moderation races passed');
}
