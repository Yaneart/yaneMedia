const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const measure = require('./measure.cjs');

module.exports = async ({
  handover,
  discovery,
  videosByUrl,
  rows,
  state,
  base,
  bytes,
  digest,
  query,
  web,
  call,
  candidate,
  search,
  resolve,
  calls,
  owner,
  http,
  cookies,
  origin,
  trace,
}) => {
  const { children, startNest, startOwner, key } = handover;
  await rows('create extension pg_stat_statements');
  const admin = query(web.adminPlaybackAdsQueryOptions('admin'));
  const stats = query(web.adminPlaybackAdStatisticsQueryOptions('admin'));
  const active = (actor) => call(actor, 200, query(web.playbackAdsQueryOptions(actor, 'launch')));
  const upload = () => web.uploadPlaybackAdVideo(new File([bytes], 'Ролик.mp4'));
  const url = await call('admin', 201, upload);
  videosByUrl.set(url, bytes);
  const settings = {
    ...(await call('admin', 200, admin)),
    enabled: true,
    prerollEnabled: true,
    videoUrls: [url],
    clickUrls: ['https://example.org/ad'],
  };
  const save = () => web.savePlaybackAdSettings(settings);
  assert.deepEqual(await call('admin', 200, save), settings);
  const clipId = digest(url);
  const report = web.createAdStatistics('preroll', [clipId]);
  const event = (type) => call('guest', 204, () => report({ type, index: 0, count: 1 }));

  async function drain(type) {
    await rows('begin');
    await rows('lock table playback_ad_impressions in access exclusive mode');
    const pending = event(type);
    try {
      for (let i = 0; ; i++) {
        const [{ blocked }] = await rows(`select exists(select from pg_locks
          where relation='playback_ad_impressions'::regclass and not granted) blocked`);
        if (blocked) break;
        assert(i < 200);
        await wait(10);
      }
    } finally {
      await rows('rollback');
      await pending;
    }
  }

  async function change(pilot) {
    const before = await state();
    assert(children[0].kill('SIGKILL'));
    await once(children[0], 'exit', { signal: AbortSignal.timeout(5000) });
    children[0] = pilot ? startOwner() : startNest();
    discovery.pilot = pilot;
    execFileSync(
      'caddy',
      ['reload', '--config', 'test/contracts/Caddyfile.discovery', '--adapter', 'caddyfile'],
      {
        env: {
          ...process.env,
          OWNER: pilot ? '3200' : '3100',
          PILOT: pilot ? 'axum' : 'nest',
          AUTH_PROXY_KEY: key,
        },
        stdio: 'pipe',
      },
    );
    await require('./discovery.cjs').ready(origin);
    assert.deepEqual(await state(), before);
  }

  let guest, user, failures, stale;
  const reset = () => web.deletePlaybackAdStatistics({ clipId, placement: 'preroll' });
  async function verify(phase) {
    if (guest) {
      await call('guest', 404, resolve(guest));
      await call('user', 404, resolve(user));
      stale ??= trace.slice(-2);
      assert.deepEqual(trace.slice(-2), stale);
    }
    const start = trace.length;
    for (const suffix of ['', '/torrent']) {
      const disabled = { status: 'disabled' };
      assert.deepEqual(
        await call('guest', 200, () => web.apiRequest('/health/ready' + suffix)),
        suffix ? disabled : { status: 'ready', features: { torrent: disabled } },
      );
    }
    for (const actor of ['guest', 'expired', 'banned']) await call(actor, 401, save);
    await call('admin', 403, save, true);
    await call('user', 403, save);
    await call('user', 403, admin);
    await call('user', 403, reset);
    await call('admin', 403, reset, true);
    await call('user', 403, upload);
    await call('admin', 403, upload, true);
    await call('user', 403, stats);
    assert.deepEqual(await call('admin', 200, admin), settings);
    assert.deepEqual(
      (await state()).files,
      Array.from(videosByUrl.values(), (data) => [digest(data) + '.mp4', digest(data)]).sort(),
    );
    for (const path of videosByUrl.keys()) await call('guest', 200, () => fetch(base + path));
    await call('guest', 206, () => fetch(base + url, { headers: { Range: 'bytes=4-7' } }));
    const ads = await active('guest');
    assert.deepEqual(ads.clipIds, settings.videoUrls.map(digest));
    assert.deepEqual(await active('user'), ads);
    assert.equal(await active('sponsor'), null);
    calls.length = 0;
    guest = await candidate('guest');
    if (!phase) cookies.user += '; ' + cookies.guest;
    user = await candidate('user');
    await call('user', 404, resolve(guest));
    await call('guest', 404, resolve(user));
    await call('user', 403, resolve(user), true);
    await call('guest', 200, resolve(guest));
    await call('user', 200, resolve(user));
    for (let i = 1; i < 6; i++) await candidate('user');
    await call('user', 429, search);
    assert.deepEqual(calls, [
      [1, 'North'],
      [1, 'Север'],
    ]);
    const errors = trace.slice(start).filter((r) => r.status >= 400);
    failures ??= errors;
    assert.deepEqual(errors, failures);
    const result = await call('admin', 200, stats);
    assert.deepEqual(
      result,
      phase
        ? [
            {
              clipId,
              placement: 'preroll',
              videoUrl: url,
              starts: 1,
              completions: phase - 1,
              skips: 0,
              errors: 0,
            },
          ]
        : [],
    );
  }

  const sample = (name) =>
    measure({
      rows,
      target: owner,
      paths: [
        '/playback/ads',
        '/admin/playback-ads',
        '/admin/playback-ads/statistics',
        '/playback/ads',
      ],
      cookie: cookies.admin,
      origin,
      owner: discovery.pilot ? 'axum' : 'nest',
      name,
      pid: children[0].pid,
      http,
      verifyReplies: true,
    });
  await verify(0);
  await drain('adstart');
  const first = await sample('started');
  await change(true);
  await verify(1);
  assert.deepEqual(await sample('started'), first);
  assert.equal(await call('admin', 201, upload), url);
  const other = Buffer.from(bytes);
  other[other.length - 1]++;
  const next = await call('admin', 201, () =>
    web.uploadPlaybackAdVideo(new File([other], 'Next.mp4')),
  );
  assert.equal(next, '/playback/ads/videos/' + digest(other) + '/Next.mp4');
  videosByUrl.set(next, other);
  settings.videoUrls.push(next);
  settings.clickUrls = ['https://example.org/updated', null];
  await assert.rejects(call('admin', 200, save, false, true), /response lost/);
  await drain('adcomplete');
  const second = await sample('completed');
  await change(false);
  await event('adcomplete');
  await verify(2);
  assert.deepEqual(await sample('completed'), second);
  await call('admin', 204, reset);
  assert.deepEqual(await call('admin', 200, stats), []);
  console.log('playback switch', trace.length, 'HTTP checks');
};
