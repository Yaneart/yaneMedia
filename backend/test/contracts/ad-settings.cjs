const assert = require('node:assert/strict');

module.exports = async ({
  call,
  admin,
  active,
  web,
  bytes,
  digest,
  state,
  trace,
  rows,
  base,
  http,
  cookies,
}) => {
  const defaults = {
    enabled: false,
    videoUrls: [],
    prerollEnabled: true,
    midrollEnabled: false,
    skipAfterSeconds: 8,
    midrollIntervalMinutes: 30,
  };
  const read = () => call('admin', 200, admin);
  const save = (settings, status = 200) =>
    call('admin', status, () => web.savePlaybackAdSettings(settings));
  assert.deepEqual(await read(), defaults);
  assert.equal(await active('guest'), null);
  for (const actor of ['guest', 'expired', 'banned', 'user', 'sponsor']) {
    const status = ['user', 'sponsor'].includes(actor) ? 403 : 401;
    await call(actor, status, admin);
    await call(actor, status, () => web.savePlaybackAdSettings(defaults));
  }
  await call('admin', 403, () => web.savePlaybackAdSettings(defaults), true);
  for (const [body, status] of [
    ['{', 400],
    [JSON.stringify({ padding: 'x'.repeat(102400) }), 413],
  ]) {
    await call('admin', status, () =>
      web.apiRequest('/admin/playback-ads', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body,
      }),
    );
  }
  const local = await call('admin', 201, () =>
    web.uploadPlaybackAdVideo(new File([bytes], 'Ролик.mp4')),
  );
  const remote = 'https://example.org/a.mp4?key=1';
  const link = 'https://example.org/ad';
  const settings = {
    ...defaults,
    enabled: true,
    midrollEnabled: true,
    skipAfterSeconds: 0,
    midrollIntervalMinutes: 1440,
    videoUrls: [remote, local, remote],
    clickUrls: [null, link, link],
  };
  for (const patch of [
    { extra: true },
    { enabled: 1 },
    { skipAfterSeconds: -1 },
    { skipAfterSeconds: 3601 },
    { midrollIntervalMinutes: 0 },
    { midrollIntervalMinutes: 1.1 },
    { videoUrls: [] },
    { videoUrls: [null] },
    { videoUrls: ['https://example.org/' + 'v'.repeat(4096)] },
    { videoUrls: [local.replace(digest(bytes), '0'.repeat(64))] },
    { videoUrls: [local + '?a'] },
    { videoUrls: ['http://example.org'] },
    { videoUrls: ['https://a:b@example.org'] },
    { videoUrls: ['https:///example.org'] },
    { videoUrls: ['https://example.org/a b'] },
    { clickUrls: [link + '\0', null, null] },
    { clickUrls: null },
    { clickUrls: [] },
    { clickUrls: [1, null, null] },
    { clickUrls: [null, 'javascript:void(0)', null] },
    { prerollEnabled: false, midrollEnabled: false },
    { videoUrls: ['https://example.org/a\0b'], clickUrls: [link] },
  ]) {
    await save({ ...settings, ...patch }, 400);
  }
  await rows('alter table playback_ad_settings add constraint reject_save check(not enabled)');
  await save(settings, 500);
  await rows('alter table playback_ad_settings drop constraint reject_save');
  assert.deepEqual(
    await save({
      ...settings,
      videoUrls: [' ' + remote, local, remote],
      clickUrls: [null, link + ' ', link],
    }),
    settings,
  );
  assert.deepEqual(await read(), settings);
  const queue = { ...settings };
  delete queue.enabled;
  const ads = { ...queue, clipIds: queue.videoUrls.map(digest) };
  for (const actor of ['guest', 'user', 'sponsor', 'user', 'admin', 'banned', 'expired'])
    assert.deepEqual(await active(actor), actor === 'sponsor' ? null : ads);
  await rows(
    "update users set sponsor_since=now()-interval '2 days', sponsor_until=now()-interval '1 day' where handle='pilot_sponsor'",
  );
  assert.deepEqual(await active('sponsor'), ads);
  const snapshot = await state();
  assert.equal(snapshot.clips.length, 2);
  trace.push(snapshot);
  const rollback = await http(base + '/admin/playback-ads', { headers: { cookie: cookies.admin } });
  assert.deepEqual(await rollback.json(), { data: settings });
  const next = {
    ...settings,
    prerollEnabled: false,
    skipAfterSeconds: 3600,
    midrollIntervalMinutes: 1,
    videoUrls: [local, remote],
  };
  delete next.clickUrls;
  const clear = { ...next, clickUrls: [null, null] };
  await call(
    'admin',
    200,
    async () => {
      await assert.rejects(web.savePlaybackAdSettings(clear), /response lost/);
    },
    false,
    true,
  );
  const committed = await state();
  assert.deepEqual(await save(clear), next);
  assert.deepEqual(await state(), committed);
  assert.deepEqual(await save(next), next);
  assert.deepEqual(await read(), next);
  assert.deepEqual((await active('user')).clipIds, [digest(local), digest(remote)]);
  await save({ ...next, enabled: false });
  assert.equal(await active('user'), null);
  await save(defaults);
  assert.deepEqual(await read(), defaults);
  assert.deepEqual((await state()).clips, snapshot.clips);
  trace.push(await state());
  const boundary = { ...defaults, videoUrls: ['https://a/' + 'x'.repeat(4085) + '✈️'] };
  assert.deepEqual(await save(boundary), boundary);
  assert.deepEqual(await read(), boundary);
  return trace;
};
