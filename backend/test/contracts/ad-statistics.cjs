const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');

module.exports = async ({
  call,
  query,
  digest,
  web,
  rows,
  trace,
  base,
  owner,
  http,
  origin,
  cookies,
  state,
}) => {
  const urls = ['https://example.org/b', 'https://example.org/a'];
  const [clipId, other] = urls.map(digest);
  await rows(
    `insert into playback_ad_clips
     select encode(sha256(convert_to(url,'UTF8')),'hex'), url from unnest($1::text[]) as url`,
    [urls],
  );
  const placement = 'preroll';
  const target = { clipId, placement };
  const impressionId = '00000000-0000-4000-8000-000000000001';
  const event = { ...target, impressionId, event: 'start' };
  const report = query(web.adminPlaybackAdStatisticsQueryOptions('admin'));
  const read = () => call('admin', 200, report);
  const reset = () => web.deletePlaybackAdStatistics(target);
  let used = 0;
  const send = async (patch = {}, status = 204, csrf = true) => {
    if (csrf && status !== 429) used++;
    const headers = { origin, 'content-type': 'application/json' };
    if (csrf) headers['x-yanemedia-csrf'] = '1';
    const res = await http(owner + '/playback/ads/events', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...event, ...patch }),
    });
    assert.equal(res.status, status);
    const h = res.headers;
    if (owner !== base) assert.equal(h.get('x-pilot-owner'), 'axum');
    assert.equal(h.get('cache-control'), 'no-store');
    assert.equal(h.get('set-cookie'), null);
    if (csrf && status !== 429) assert.equal(h.get('x-ratelimit-limit'), '180');
    if (status === 429) assert.equal(h.get('retry-after'), '60');
    const body = await res.text();
    if (status === 204) assert.equal(body, '');
    else trace.push({ status, body: JSON.parse(body) });
    return Number(h.get('x-ratelimit-remaining'));
  };
  assert.deepEqual(await read(), []);
  await send({}, 403, false);
  for (const patch of [
    { clipId: clipId.toUpperCase() },
    { placement: 'postroll' },
    { event: 'end' },
    { impressionId: impressionId.replace('4000', '1000') },
    { viewer: 1 },
    { event: null },
  ])
    await send(patch, 400);
  await send({ clipId: '0'.repeat(64) });
  assert.deepEqual((await state()).impressions, []);
  const record = web.createAdStatistics(placement, [clipId]);
  for (const [type, lost] of [
    ['adcomplete'],
    ['adstart', true],
    ['adskip'],
    ['adcomplete'],
    ['adstart'],
  ]) {
    used++;
    await call('guest', 204, () => record({ type, index: 0, count: 1 }), false, lost);
  }
  for (const actor of ['guest', 'expired', 'banned', 'user', 'sponsor']) {
    const status = ['user', 'sponsor'].includes(actor) ? 403 : 401;
    await call(actor, status, report);
    await call(actor, status, reset);
  }
  await call('admin', 403, reset, true);
  await call('admin', 400, () => web.deletePlaybackAdStatistics({ ...target, placement: 'bad' }));
  await call('admin', 400, () => web.deletePlaybackAdStatistics({ ...target, clipId: 'bad' }));
  await Promise.all([send(), send({ event: 'skip' }), send(), send({ event: 'skip' })]);
  await send({ clipId: other, event: 'error' });
  await send({ placement: 'midroll', event: 'complete' });
  await send({ clipId: other, impressionId: impressionId.slice(0, -1) + '2', event: 'error' });
  await send({ placement: 'midroll', impressionId: impressionId.slice(0, -1) + '3' });
  const counts = { ...target, videoUrl: urls[0], starts: 0, skips: 0, errors: 0, completions: 0 };
  const expected = [
    { ...counts, clipId: other, videoUrl: urls[1], errors: 1 },
    { ...counts, starts: 2, skips: 1, completions: 1 },
    { ...counts, placement: 'midroll', starts: 1 },
  ];
  assert.deepEqual(await read(), expected);
  const rollback = await http(base + '/admin/playback-ads/statistics', {
    headers: { cookie: cookies.admin },
  });
  assert.deepEqual((await rollback.json()).data, expected);
  await call('admin', 204, reset);
  await call('admin', 204, reset);
  expected.splice(1, 1);
  assert.deepEqual(await read(), expected);
  // Hold the row until both HTTP writers have reached PostgreSQL.
  await send();
  await rows('begin');
  await rows('select id from playback_ad_impressions where id=$1 for update', [impressionId]);
  const race = Promise.all([send({ event: 'complete' }), call('admin', 204, reset)]);
  try {
    for (let attempt = 0; ; attempt++) {
      await rows('select pg_stat_clear_snapshot()');
      const [{ waiting }] = await rows(`select count(*)::int as waiting from pg_stat_activity
        where datname=current_database() and wait_event_type='Lock'
        and query like '%playback_ad_impressions%'`);
      if (waiting === 2) break;
      assert(attempt < 150, 'event and reset must overlap');
      await wait(10);
    }
  } finally {
    await rows('rollback');
  }
  await race;
  const after = (await state()).impressions.filter(
    (r) => r.clip_id === clipId && r.placement === placement,
  );
  // Reset can win first, in which case the later outcome creates a new row.
  if (after.length)
    assert.deepEqual(after, [{ clip_id: clipId, placement, started: false, outcome: 'complete' }]);
  await call('admin', 204, reset);
  await rows(
    'alter table playback_ad_impressions add constraint reject_start check (not started) not valid',
  );
  await send({}, 500);
  await rows('alter table playback_ad_impressions drop constraint reject_start');
  assert.deepEqual(await read(), expected);
  while (used < 180) {
    const remaining = await send({ clipId: '0'.repeat(64) });
    assert.equal(remaining, 180 - used);
  }
  // Distinguish a fresh block from the remaining time of the oldest hit.
  await wait(1100);
  await send({}, 429);
  assert.deepEqual(await read(), expected);
  trace.push(await state());
  return trace;
};
