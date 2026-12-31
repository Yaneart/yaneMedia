const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { generateToken, hashToken } = require('../../src/auth/token');
const web = require('/web.cjs');

const infoHash = 'ab'.repeat(20);
const magnet = new URLSearchParams([
  ['xt', 'urn:btih:' + infoHash],
  ['tr', 'udp://tracker.opentrackr.org:1337/announce'],
  ['tr', 'udp://open.demonii.com:1337/announce'],
]);
const mediaRef = 'work_00000000-0000-4000-8000-000000000001';
const bytes = Buffer.from(
  '000000106674797069736f6d00000000000000096d6f6f7601000000096d64617402',
  'hex',
);
const digest = (value) => createHash('sha256').update(value).digest('hex');

module.exports = async ({
  db,
  base,
  http,
  origin,
  session,
  adsRoot,
  videos,
  adSettings,
  adStatistics,
  discovery,
  owner,
}) => {
  const trace = [];
  const cookies = {};
  const signal = new AbortController().signal;
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  await rows("insert into media_works(media_ref,type,slug) values ($1,'movie','north')", [
    mediaRef,
  ]);
  for (const role of ['admin', 'user', 'sponsor', 'expired', 'banned']) {
    const token = generateToken();
    const [{ id }] = await rows(
      `insert into users(handle,display_name,role,email,email_verified_at,sponsor_since,banned_at)
    values($1,$1,$2,$3,now(),case when $4 then now() end,case when $5 then now() end) returning id`,
      [
        'pilot_' + role,
        role === 'admin' ? 'admin' : 'user',
        role + '@example.org',
        role === 'sponsor',
        role === 'banned',
      ],
    );
    await rows(
      'insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+$3::interval)',
      [hashToken(token), id, role === 'expired' ? '-1 day' : '1 day'],
    );
    cookies[role] = session + '=' + token;
  }
  if (discovery)
    await rows(
      "insert into media_work_aliases(namespace,value,media_ref) values('tmdb','1',$1),('imdb','tt0000001',$1)",
      [mediaRef],
    );
  fs.mkdirSync(adsRoot);
  const state = async () => ({
    files: fs
      .readdirSync(adsRoot)
      .sort()
      .map((name) => [
        name,
        fs.statSync(adsRoot + '/' + name).isDirectory()
          ? 'directory'
          : digest(fs.readFileSync(adsRoot + '/' + name)),
      ]),
    settings: await rows('select * from playback_ad_settings'),
    clips: await rows('select * from playback_ad_clips order by id'),
    impressions: await rows(
      'select clip_id,placement,started,outcome from playback_ad_impressions order by clip_id,placement',
    ),
  });
  if (videos && !adSettings)
    return require('./ad-videos.cjs')({
      base,
      owner,
      http,
      origin,
      cookies,
      bytes,
      digest,
      state,
      adsRoot,
      web,
    });
  const videosByUrl = new Map();
  let impression;
  async function call(actor, status, action, noCsrf = false, loseResponse = false) {
    const before = status >= 400 ? await state() : null;
    let pending;
    global.fetch = (url, init = {}) => {
      assert(url.startsWith(base + '/'));
      const path = url.slice(base.length);
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      headers.set('origin', origin);
      if (init.credentials === 'include' && cookies[actor]) {
        const cookie = cookies[actor]
          .split('; ')
          .filter(
            (part) =>
              path.startsWith('/torrent-discovery/') || !part.startsWith('yanemedia_discovery='),
          )
          .join('; ');
        if (cookie) headers.set('cookie', cookie);
      }
      if (method !== 'GET') assert.equal(headers.get('x-yanemedia-csrf'), '1');
      if (noCsrf) headers.delete('x-yanemedia-csrf');
      const entry = { actor, method, path, csrf: headers.has('x-yanemedia-csrf') };
      if (path === '/playback/ads/events') {
        assert.equal(init.credentials, 'omit');
        assert.equal(init.keepalive, true);
        const { impressionId, ...event } = JSON.parse(init.body);
        impression ??= impressionId;
        assert.equal(impressionId, impression);
        entry.event = event;
      }
      pending = http(owner + path, { ...init, headers }).then(async (res) => {
        const h = res.headers;
        if (discovery) assert.equal(h.get('x-pilot-owner'), discovery.pilot ? 'axum' : 'nest');
        if (discovery?.handover && !path.startsWith('/torrent-discovery/')) {
          assert.equal(h.get('set-cookie'), null);
          if (!path.startsWith('/playback/ads/videos/'))
            assert.equal(h.get('cache-control'), 'no-store');
        }
        if (adSettings) {
          if (owner !== base) assert.equal(h.get('x-pilot-owner'), 'axum');
          assert.equal(h.get('cache-control'), 'no-store');
          assert.equal(h.get('set-cookie'), null);
        }
        assert.equal(res.status, status, path);
        entry.status = res.status;
        if (discovery && status === 429)
          assert(Number(h.get('retry-after')) > 0 && Number(h.get('retry-after')) <= 60);
        entry.cache = h.get('cache-control');
        entry.limit = h.get('x-ratelimit-limit');
        if (status < 400 && !path.startsWith('/playback/ads/videos/'))
          assert.equal(entry.cache, 'no-store');
        if (path.startsWith('/torrent-discovery/')) {
          assert.equal(h.get('cross-origin-resource-policy'), 'same-site');
          assert.match(entry.cache, /no-store/);
        }
        const cookie = h.get('set-cookie');
        if (cookie) {
          assert.equal(actor, 'guest');
          assert.equal(cookies.guest, undefined);
          assert.match(cookie, /^yanemedia_discovery=[a-f0-9]{64};/);
          cookies.guest = cookie.split(';')[0];
          entry.cookie = cookie
            .split('; ')
            .slice(1)
            .filter((part) => !part.startsWith('Expires='));
          assert.deepEqual(entry.cookie, [
            'Max-Age=2592000',
            'Path=/api/v1/torrent-discovery',
            'HttpOnly',
            ...(discovery ? ['Secure'] : []),
            'SameSite=Lax',
          ]);
        }
        if (h.get('content-type') === 'video/mp4') {
          const content = Buffer.from(await res.clone().arrayBuffer());
          const expected = videosByUrl.get(path) ?? bytes;
          assert.deepEqual(content, status === 206 ? expected.subarray(4, 8) : expected);
          entry.range = h.get('content-range');
          assert.equal(entry.cache, 'public, max-age=31536000, immutable');
          if (status === 206) assert.equal(entry.range, 'bytes 4-7/' + bytes.length);
          entry.hash = digest(content);
        } else if (status !== 204) {
          const body = await res.clone().json();
          if (status >= 400) assert(body.error?.code && !body.data);
          if (adSettings && init.body === '{') {
            assert.equal(
              body.error.message,
              owner === base
                ? "Expected property name or '}' in JSON at position 1 (line 1 column 2)"
                : 'Invalid request body',
            );
            body.error.message = 'invalid JSON';
          }
          if (path.startsWith('/torrent-discovery/') && (method === 'GET' || status >= 400))
            assert(!JSON.stringify(body).toLowerCase().includes(infoHash));
          if (body.data?.candidates) {
            assert.equal(body.data.expiresInSeconds, 600);
            assert.equal(body.data.candidates.length, 1);
            body.data.candidates[0].candidateRef = 'candidate';
          }
          if (path === '/torrent-discovery/resolve' && status === 200) {
            assert.deepEqual(body.data.locator, { kind: 'magnet', value: 'magnet:?' + magnet });
            body.data.locator.value = 'fixture';
            body.data.expiresAt = 'validated by Web';
          }
          assert(
            !/magnet:|candidate_[A-Za-z0-9_-]{24}|yanemedia_session|yanemedia_discovery/.test(
              JSON.stringify(body),
            ),
          );
          entry.body = body;
        } else assert.equal(await res.clone().text(), '');
        trace.push(entry);
        return res;
      });
      if (loseResponse)
        return pending.then(() => {
          throw new Error('response lost');
        });
      return pending;
    };
    try {
      const result =
        status >= 400 ? await assert.rejects(action, (e) => e.status === status) : await action();
      assert(pending);
      await pending;
      if (before) assert.deepEqual(await state(), before);
      return result;
    } finally {
      global.fetch = http;
    }
  }
  const query = (options) => () => options.queryFn({ signal });
  if (discovery)
    return require('./discovery.cjs').check({
      call,
      owner,
      origin,
      http,
      trace,
      mediaRef,
      cookies,
      web,
      signal,
      discovery,
      rows,
      state,
      base,
      bytes,
      digest,
      query,
      videosByUrl,
      ...discovery,
    });
  const admin = query(web.adminPlaybackAdsQueryOptions('admin'));
  const active = (actor) => call(actor, 200, query(web.playbackAdsQueryOptions(actor, 'launch')));
  if (adStatistics)
    return require('./ad-statistics.cjs')({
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
    });
  if (adSettings)
    return require('./ad-settings.cjs')({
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
    });
  const statistics = () =>
    call('admin', 200, query(web.adminPlaybackAdStatisticsQueryOptions('admin')));
  for (const path of ['/health/ready', '/health/ready/torrent']) {
    const disabled = { status: 'disabled' };
    assert.deepEqual(
      await call('guest', 200, () => web.apiRequest(path)),
      path.endsWith('torrent') ? disabled : { status: 'ready', features: { torrent: disabled } },
    );
  }
  assert.equal(await active('guest'), null);
  const defaults = await call('admin', 200, admin);
  const upload = () => web.uploadPlaybackAdVideo(new File([bytes], 'Ролик.mp4'));
  await call('user', 403, upload);
  const url = await call('admin', 201, upload);
  assert.deepEqual((await state()).files, [[digest(bytes) + '.mp4', digest(bytes)]]);
  assert.equal(
    url,
    '/playback/ads/videos/' + digest(bytes) + '/' + encodeURIComponent('Ролик.mp4'),
  );
  await call('guest', 200, () => fetch(base + url));
  await call('guest', 206, () => fetch(base + url, { headers: { Range: 'bytes=4-7' } }));
  const settings = {
    ...defaults,
    enabled: true,
    prerollEnabled: true,
    videoUrls: [url],
    clickUrls: ['https://example.org/ad'],
  };
  const save = () => web.savePlaybackAdSettings(settings);
  for (const actor of ['guest', 'expired', 'banned']) await call(actor, 401, save);
  await call('admin', 403, save, true);
  await call('user', 403, save);
  assert.deepEqual(await call('admin', 200, save), settings);
  assert.deepEqual(await call('admin', 200, admin), settings);
  const ads = await active('guest');
  assert.deepEqual(await active('user'), ads);
  assert.equal(await active('sponsor'), null);
  assert.deepEqual(ads.clipIds, [digest(url)]);
  const report = web.createAdStatistics('preroll', ads.clipIds);
  for (const type of ['adstart', 'adcomplete', 'adcomplete']) {
    await call('user', 204, () => report({ type, index: 0, count: 1 }));
    trace.push(await state());
  }
  const stats = await statistics();
  assert.equal(stats.length, 1);
  const [stat] = stats;
  assert.equal(stat.clipId, digest(url));
  assert.equal(stat.placement, 'preroll');
  assert.equal(stat.starts, 1);
  assert.equal(stat.completions, 1);
  const reset = () => web.deletePlaybackAdStatistics(stat);
  await call('user', 403, reset);
  await call('admin', 204, reset);
  assert.deepEqual(await statistics(), []);
  trace.push(await state());
  const search = () => web.getTorrentCandidates(mediaRef, undefined, undefined, signal);
  const resolve = (ref) => () => web.resolveTorrentCandidate(ref, signal);
  const candidate = async (actor) => (await call(actor, 200, search)).candidates[0].candidateRef;
  const guest = await candidate('guest');
  assert(cookies.guest);
  cookies.user += '; ' + cookies.guest;
  await call('user', 404, resolve(guest));
  await call('guest', 200, resolve(guest));
  const user = await candidate('user');
  await call('guest', 404, resolve(user));
  await call('user', 403, resolve(user), true);
  await call('user', 200, resolve(user));
  return trace;
};
