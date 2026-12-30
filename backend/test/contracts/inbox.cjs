const assert = require('node:assert/strict');
const web = require('/web.cjs');
module.exports = async ({ db, check, ids, work, trace, http, base, origin, cookie }) => {
  const malformed = async (path) => {
    const before = await db.query(
      'select id,read_at,cleared_at,clear_batch from release_notifications order by id',
    );
    const res = await http(base + '/release-notifications/' + path, {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json', 'X-YaneMedia-CSRF': '1' },
      body: '{',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'VALIDATION_FAILED');
    assert.deepEqual(
      (
        await db.query(
          'select id,read_at,cleared_at,clear_batch from release_notifications order by id',
        )
      ).rows,
      before.rows,
    );
  };
  const list = (before) => () => web.getReleaseInbox(before);
  const read = (id) => () => web.markReleaseNotificationRead(id);
  const clear = async () => {
    const { token } = await check('a', 200, web.clearReleaseNotifications);
    trace.at(-1).body.data.token = 'batch';
    return token;
  };
  const undo = async (device, status, token) => {
    await check(device, status, () => web.undoReleaseNotificationClear(token), {
      code: 'RESOURCE_NOT_FOUND',
    });
    trace.at(-1).path = trace.at(-1).path.replace(token, 'batch');
  };
  for (const fn of [
    list(),
    read(),
    read(ids.b),
    web.clearReleaseNotifications,
    () => web.undoReleaseNotificationClear(ids.a),
  ]) {
    await check('guest', 401, fn);
    if (trace.at(-1).method === 'POST') await check('a', 403, fn, { noCsrf: true });
  }
  await check('a', 400, list('bad'));
  await check('a', 400, list('0000-01-01T00:00:00.000000Z_' + ids.a));
  await check('a', 400, read('bad'));
  assert.equal((await check('a', 200, list())).latestDelivery, null);
  await db.query(
    `insert into release_notifications(id,user_id,media_ref,event,event_key,title,release_date,created_at)
 select ('11111111-1111-4111-8111-'||lpad(i::text,12,'0'))::uuid,$1,$2,'movie-today',i::text,'Movie','2026-12-30','2026-12-30 00:00Z'::timestamptz+i*interval '1 microsecond' from generate_series(1,31)i`,
    [ids.a, work],
  );
  await malformed('clear');
  await malformed('read');
  const page = await check('a', 200, list());
  assert.equal(page.unreadCount, 31);
  assert.equal(page.items.length, 30);
  assert.equal(page.next, '2026-12-30T00:00:00.000002Z_' + page.items[29].id);
  const last = await check('a', 200, list(page.next));
  const direct = await check('a', 200, list(), { direct: true });
  assert.deepEqual(await check('a', 200, list(direct.next)), last);
  assert.deepEqual(await check('a', 200, list(page.next), { direct: true }), last);
  assert.equal(last.items.length, 1);
  const id = last.items[0].id;
  await check('b', 204, read(id));
  assert.equal((await check('a', 200, list())).unreadCount, 31);
  await check('a', 204, read(id));
  await check('a', 204, read(id));
  assert.equal((await check('a', 200, list())).unreadCount, 30);
  const token = await clear();
  const hidden = await check('a', 200, list());
  assert.deepEqual(hidden, {
    items: [],
    unreadCount: 0,
    next: null,
    latestDelivery: page.latestDelivery,
  });
  await malformed('clear/' + token + '/undo');
  await undo('b', 404, token);
  await undo('a', 204, token);
  await undo('a', 404, token);
  await check('a', 204, read());
  assert.equal(
    (await db.query('select from release_notifications where read_at is null')).rowCount,
    0,
  );
  const expired = await clear();
  await db.query("update release_notifications set cleared_at=now()-interval '31 seconds'");
  await undo('a', 404, expired);
  await db.query('delete from release_notifications');
};
