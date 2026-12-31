const assert = require('node:assert/strict');
const fs = require('node:fs');

module.exports = async ({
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
}) => {
  const trace = [];
  const path = '/admin/playback-ads/videos';
  const key = digest(bytes);
  const url = '/playback/ads/videos/' + key + '/' + encodeURIComponent('Ролик.mp4');
  const immutable = 'public, max-age=31536000, immutable';
  async function check(target, status, init = {}, server = owner) {
    const before = status >= 400 ? await state() : null;
    const res = await http(server + target, init);
    const h = res.headers;
    if (server !== base) assert.equal(h.get('x-pilot-owner'), 'axum');
    assert.equal(res.status, status);
    const cache = h.get('cache-control');
    const range = h.get('content-range');
    const entry = {
      target,
      status,
      cache,
      range,
      limit: h.get('x-ratelimit-limit'),
      remaining: h.get('x-ratelimit-remaining'),
    };
    assert.equal(h.get('set-cookie'), null);
    if (target === path || status >= 400) {
      entry.body = await res.clone().json();
      assert.equal(cache, 'no-store');
      assert.match(h.get('content-type'), /^application\/json/);
      if (status === 416) {
        assert.equal(range, 'bytes */' + bytes.length);
        assert.equal(entry.body.error.code, 'RANGE_NOT_SATISFIABLE');
      }
      if (before) {
        assert(entry.body.error && !entry.body.data);
        assert.deepEqual(await state(), before);
      }
      if (status === 429) assert(+h.get('retry-after') > 0 && +h.get('retry-after') <= 60);
    } else {
      assert.equal(cache, immutable);
      if (status !== 304) {
        assert.equal(h.get('content-type'), 'video/mp4');
        assert.equal(h.get('x-content-type-options'), 'nosniff');
        assert.equal(h.get('content-security-policy'), "default-src 'none'; sandbox");
        assert.equal(h.get('accept-ranges'), 'bytes');
        const [start, end] = range ? range.match(/\d+/g).map(Number) : [0, bytes.length - 1];
        assert.equal(+h.get('content-length'), end - start + 1);
        assert.deepEqual(
          Buffer.from(await res.arrayBuffer()),
          init.method === 'HEAD' ? Buffer.alloc(0) : bytes.subarray(start, end + 1),
        );
      }
    }
    trace.push(entry);
    return res;
  }
  async function upload(status, actor = 'admin', name = 'Ролик.mp4', data = bytes, csrf = true) {
    let pending;
    global.fetch = (address, init) => {
      assert.equal(address, base + path);
      assert.equal(init.credentials, 'include');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-yanemedia-csrf'), '1');
      if (!csrf) headers.delete('x-yanemedia-csrf');
      if (cookies[actor]) headers.set('cookie', cookies[actor]);
      headers.set('origin', origin);
      return (pending = check(path, status, { ...init, headers }));
    };
    try {
      const action = () => web.uploadPlaybackAdVideo(new File([data], name));
      if (status === 201) return await action();
      await assert.rejects(action);
      assert(pending);
      await pending;
    } finally {
      global.fetch = http;
    }
  }
  for (const actor of ['guest', 'expired', 'banned', 'user', 'sponsor'])
    await upload(['user', 'sponsor'].includes(actor) ? 403 : 401, actor);
  await upload(403, 'admin', undefined, undefined, false);
  await check(url, 404);
  assert.equal(await upload(201), url);

  assert.equal(trace.at(-1).remaining, '11');
  const first = await check(url, 200);
  assert.equal(first.headers.get('etag'), null);
  const modified = first.headers.get('last-modified');
  assert(modified);
  await check(url, 200, { method: 'HEAD' });
  await check(url.replace(key, key.toUpperCase()), 404);
  await check(url.replace(key, 'bad'), 404);
  await check(url, 304, { headers: { 'if-modified-since': modified, 'cache-control': 'public' } });
  await check(url, 412, { headers: { 'if-unmodified-since': 'Thu, 01 Jan 1970 00:00:00 GMT' } });
  await check(url, 412, { headers: { 'if-match': '"stale"' } });
  await check(url, 206, { headers: { range: 'bytes=0-1', 'if-range': modified } });
  await check(url, 200, { headers: { range: 'bytes=0-1', 'if-range': '"stale"' } });
  for (const [range, expected] of [
    ['0-0', '0-0'],
    ['4-', '4-33'],
    ['-4', '30-33'],
    ['30-999', '30-33'],
    ['2-3,0-1', '0-3'],
  ]) {
    const res = await check(url, 206, { headers: { range: 'bytes=' + range } });
    assert.equal(res.headers.get('content-range'), 'bytes ' + expected + '/34');
  }
  await check(url, 200, { headers: { range: 'bytes=0-1,5-6' } });
  await check(url, 416, { headers: { range: 'bytes=500-' } });
  await check(url, 416, { headers: { range: 'bytes=5-3' } });
  await check(url, 200, {}, base);
  const alias = await upload(201, 'admin', '  🎬/a\\b %!.MP4');
  assert.equal(alias, url.slice(0, url.lastIndexOf('/') + 1) + encodeURIComponent('🎬_a_b %!.mp4'));
  await check(alias, 200);
  assert.deepEqual((await state()).files, [[key + '.mp4', key]]);
  await upload(415, 'admin', 'x.mp4', bytes.subarray(0, 25));
  await upload(415, 'admin', 'x.mov');
  const fake = Buffer.from(bytes);
  fake[4] |= 128;
  await upload(415, 'admin', 'x.mp4', fake);
  const other = Buffer.from(bytes);
  other[33]++;
  const blocked = adsRoot + '/' + digest(other) + '.mp4';
  fs.mkdirSync(blocked);
  await upload(500, 'admin', 'x.mp4', other);
  fs.rmdirSync(blocked);
  const big = Buffer.alloc(50 * 1024 * 1024 + 1);
  bytes.copy(big);
  big.writeUInt32BE(0, 25);
  await upload(413, 'admin', 'x.mp4', big);
  const exact = big.subarray(0, -1);
  const bigUrl = await upload(201, 'admin', '  .mp4', exact);
  assert.equal(bigUrl, '/playback/ads/videos/' + digest(exact) + '/video.mp4');
  assert.equal(digest(fs.readFileSync(adsRoot + '/' + digest(exact) + '.mp4')), digest(exact));
  const long = '🙂'.repeat(121);
  assert(
    (await upload(201, 'admin', long + '.mp4')).endsWith(
      '/' + encodeURIComponent('🙂'.repeat(120)) + '.mp4',
    ),
  );
  await upload(400, 'admin', 'a'.repeat(2048) + '.mp4');
  // Discard the successful response before Web sees it, then retry the same bytes.
  const body = new FormData();
  body.append('name', 'retry.mp4');
  body.append('video', new Blob([other]), 'upload.mp4');
  const headers = { origin, cookie: cookies.admin, 'x-yanemedia-csrf': '1' };
  await check(path, 201, { method: 'POST', headers, body });
  const published = await state();
  assert.equal(await upload(201, 'admin', 'retry.mp4', other), trace.at(-2).body.data.videoUrl);
  assert.deepEqual(await state(), published);
  assert.equal(trace.at(-1).remaining, '0');
  await upload(429);
  await check(path + '/', 429, { method: 'POST', headers, body });
  const snapshot = await state();
  assert.equal(snapshot.files.length, 3);
  trace.push(snapshot);
  return trace;
};
