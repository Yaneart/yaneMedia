const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { Agent } = require('undici');
const sharp = require('sharp');
const web = require('/web.cjs');
const { generateToken, hashToken } = require('../../src/auth/token');

module.exports = async function avatars({
  db,
  root,
  pilot,
  base,
  proxy,
  origin,
  session,
  http,
  database,
}) {
  const trace = [];
  const endpoint = pilot ? proxy : base;
  fs.mkdirSync(root, { recursive: true });
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const users = [];
  for (let i = 1; i <= 4; i++) {
    const token = generateToken();
    const [{ id }] =
      await rows(`insert into users(handle,display_name,email,email_verified_at,created_at,sponsor_since)
    values('pilot_${i}','Pilot ${i}','pilot${i}@example.org',now(),'2026-01-01',${i === 1 ? 'now()' : 'null'}) returning id`);
    await rows(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), id],
    );
    users.push({
      id,
      cookie: session + '=' + token,
      dispatcher: new Agent({ localAddress: '127.0.0.' + (i + 1) }),
    });
  }
  const [a, b, c, d] = users;
  const files = () => fs.readdirSync(root).sort();
  const snapshot = async () => [
    files(),
    await rows('select id,avatar_asset_id,avatar_frame,updated_at from users order by id'),
    await rows('select * from profile_assets order by id'),
  ];
  async function call(user, status, action, options = {}) {
    const before = status >= 400 ? await snapshot() : null;
    let result;
    global.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-yanemedia-csrf'), '1');
      assert.equal(init.credentials, 'include');
      if (user) headers.set('cookie', user.cookie);
      headers.set('origin', origin);
      if (options.noCsrf) headers.delete('x-yanemedia-csrf');
      const path = url.slice(base.length);
      const res = await http((options.nest ? base : endpoint) + path, {
        ...init,
        headers,
        dispatcher: user?.dispatcher,
      });
      const payload = await res.clone().json();
      const h = res.headers;
      if (pilot && !options.nest) assert.equal(h.get('x-pilot-owner'), 'axum');
      if (res.status !== status)
        console.error({ pilot, path, expected: status, actual: res.status });
      assert.equal(res.status, status);
      assert.equal(h.get('cache-control'), 'no-store');
      assert(!h.has('set-cookie'));
      if (status === 429) assert(Number(h.get('retry-after')) > 0);
      if (status === 200) assert.equal(payload.data.handle, 'pilot_' + (users.indexOf(user) + 1));
      result = payload.data?.avatarUrl;
      if (result) payload.data.avatarUrl = 'avatar';
      trace.push({ path, method: init.method, status, payload, limit: h.get('x-ratelimit-limit') });
      return res;
    };
    if (status >= 400) {
      await assert.rejects(action, (e) => e.status === status);
      assert.deepEqual(await snapshot(), before);
    } else {
      const profile = await action();
      assert.equal(profile.avatarUrl, result ? new URL(result, base).href : null);
    }
    return result?.split('/').pop();
  }
  async function read(key, status, server = endpoint, match = false) {
    const etag = '"' + key.slice(7, -5) + '"';
    const res = await http(server + '/profile-assets/' + key, {
      headers: match ? { 'if-none-match': '"other", ' + etag } : {},
    });
    if (pilot && server === proxy) assert.equal(res.headers.get('x-pilot-owner'), 'axum');
    assert.equal(res.status, status);
    const h = res.headers;
    if (status === 404) {
      assert.equal((await res.json()).error.code, 'RESOURCE_NOT_FOUND');
    } else {
      assert.equal(h.get('etag'), etag);
      assert.equal(h.get('cache-control'), 'public, no-cache');
      if (status === 200) assert.equal(h.get('content-type'), 'image/webp');
      assert.equal(h.get('content-security-policy'), "default-src 'none'; sandbox");
      assert.equal(h.get('x-content-type-options'), 'nosniff');
      assert.match(h.get('vary'), /Origin/);
      const data = Buffer.from(await res.arrayBuffer());
      if (status === 304) assert.equal(data.length, 0);
      else {
        assert.deepEqual(data, fs.readFileSync(root + '/' + key));
        const { width, height, format } = await sharp(data).metadata();
        assert.deepEqual([width, height, format], [512, 512, 'webp']);
        const [row] = await rows(
          'select a.* from profile_assets a join users u on u.avatar_asset_id=a.id where u.id=$1',
          [a.id],
        );
        assert.equal(key, 'avatar_' + row.id + '.webp');
        assert.equal(row.checksum, createHash('sha256').update(data).digest('hex'));
        assert.equal(Number(row.byte_size), data.length);
        assert.equal(Number(h.get('content-length')), data.length);
      }
    }
    trace.push({ status, cache: h.get('cache-control') });
  }
  const image = sharp({ create: { width: 64, height: 32, channels: 3, background: '#4b78aa' } });
  const file = (data, type = 'image/png') => new File([data], 'image', { type });
  const png = file(await image.png().toBuffer());
  const put = (f) => () => web.updateProfileAvatar(f);
  const frame = (f) => () => web.updateAvatarFrame(f);
  const clear = web.deleteProfileAvatar;
  for (const action of [put(png), frame('neon'), clear]) {
    await call(null, 401, action);
    await call(a, 403, action, { noCsrf: true });
  }
  await call(b, 403, frame('gold'));
  await rows(
    "update users set sponsor_since=now()-interval '2 days',sponsor_until=now()-interval '1 day' where id=$1",
    [c.id],
  );
  await call(c, 403, frame(null));
  await call(a, 400, frame('silver'));
  for (const f of ['gold', 'aurora', 'ruby', 'neon', null]) {
    await call(a, 200, frame(f));
    assert.equal(trace.at(-1).payload.data.avatarFrame, f ?? undefined);
  }
  const old = await call(a, 200, put(png), { nest: true });
  await read(old, 200);
  await read(old, 304, endpoint, true);
  await rows(`create function fail_avatar() returns trigger language plpgsql as $$ begin raise exception 'fixture'; end $$;
 create trigger fail before update of avatar_asset_id on users for each row execute function fail_avatar()`);
  await call(a, 500, put(png));
  await rows('drop trigger fail on users');
  await rows(`create constraint trigger fail after update on users deferrable initially deferred
    for each row execute function fail_avatar()`);
  await call(d, 500, put(png));
  await rows('drop trigger fail on users');
  const previous = await call(d, 200, put(png));
  // Only fill the small isolated avatar mount. A late write error must not publish a key.
  const { bsize, bavail } = fs.statfsSync(root);
  assert(bsize * bavail > 0 && bsize * bavail <= 4 * 1024 * 1024);
  fs.writeFileSync(root + '/filler', Buffer.alloc(bsize * bavail));
  assert.equal(fs.statfsSync(root).bavail, 0);
  await call(d, 500, put(png));
  fs.unlinkSync(root + '/filler');
  await read(previous, 304, endpoint, true);
  await call(d, 200, clear);
  await read(old, 200, base);
  let current = old;
  // The repeat models a lost success response. Each replacement revokes the previous key.
  const webp = file(await image.webp().toBuffer(), 'image/webp');
  for (const f of [file(await image.jpeg().toBuffer(), 'image/jpeg'), webp, webp]) {
    const next = await call(a, 200, put(f));
    assert.notEqual(next, current);
    await read(current, 404, endpoint, true);
    assert.deepEqual(files(), [next]);
    await read(next, 200);
    await read(next, 200, base);
    current = next;
  }
  await call(b, 415, put(file('<svg/>', 'image/svg+xml')));
  await call(b, 415, put(file(await png.arrayBuffer(), 'image/jpeg')));
  await call(b, 415, put(file('bad')));
  await call(b, 413, put(file(Buffer.alloc(5242881))));
  // Fill a valid PNG to exactly 5 MiB with a private ancillary chunk before IEND.
  const source = Buffer.from(await png.arrayBuffer());
  const chunk = Buffer.alloc(5 * 1024 * 1024 - source.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('paDd', 4);
  chunk.writeUInt32BE(require('node:zlib').crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const full = file(Buffer.concat([source.subarray(0, -12), chunk, source.subarray(-12)]));
  const other = await call(b, 200, put(full));
  assert.notEqual(other, current);
  await call(b, 429, put(png));
  const huge = await sharp({
    create: { width: 6400, height: 6251, channels: 3, background: '#123456' },
  })
    .png()
    .toBuffer();
  await call(c, 415, put(file(huge)));
  for (const count of [0, 1, 2]) {
    const body = new FormData();
    for (let i = 0; i < count; i++) body.append('avatar', png);
    if (count === 1) body.append('other', 'x');
    await call(c, 400, () =>
      web.apiRequest('/profile/avatar', {
        method: 'PUT',
        headers: { 'X-YaneMedia-CSRF': '1' },
        credentials: 'include',
        body,
      }),
    );
  }
  await call(b, 200, clear);
  await read(other, 404);
  await read(current, 200);
  await sweep({ db, root, pilot, database, files, current, trace, read });
  await read(current, 200, base);
  await call(a, 200, clear);
  await read(current, 404, base);
  await call(a, 200, clear);
  for (let i = 0; i < 3; i++) await call(a, 200, clear);
  await call(a, 429, clear);
  for (let i = 0; i < 14; i++) await call(a, 200, frame(null));
  await call(a, 429, frame(null));
  await rows('delete from sessions where user_id=$1', [d.id]);
  await call(d, 401, put(png));
  return trace;
};

async function sweep({ db, root, pilot, database, files, current, trace, read }) {
  const key = (n) => 'avatar_10000000-0000-4000-8000-00000000000' + n + '.webp';
  for (const name of [key(1), key(2), key(3), 'other.txt']) {
    fs.writeFileSync(root + '/' + name, 'test');
    if (name !== key(3)) fs.utimesSync(root + '/' + name, 1, 1);
  }
  await db.query(`update profile_assets set created_at=now()-interval '2 days';
 insert into profile_assets select gen_random_uuid(),'${key(1)}',mime_type,width,height,byte_size,checksum,created_at from profile_assets`);
  await read(key(1), 404);
  await read(key(2), 404);
  const config = { getOrThrow: () => root, get: () => 24 };
  const repo = new (require('../../src/profile/profile.repository').ProfileRepository)({
    db: require('drizzle-orm/node-postgres').drizzle(db),
  });
  const store = new (require('../../src/profile/profile-asset.store').ProfileAssetStore)(config);
  const service =
    new (require('../../src/profile/profile-asset-cleanup.service').ProfileAssetCleanupService)(
      config,
      repo,
      store,
    );
  if (pilot) {
    assert.throws(
      () =>
        execFileSync('/avatar-cleanup', ['--apply', '--delete'], {
          env: { DATABASE_URL: database, PROFILE_ASSETS_ROOT: root },
          stdio: 'pipe',
        }),
      { status: 1, message: /usage: avatar-cleanup/ },
    );
  }
  for (const apply of [false, true, true]) {
    const report = pilot
      ? JSON.parse(
          execFileSync('/avatar-cleanup', apply ? ['--apply'] : [], {
            env: { DATABASE_URL: database, PROFILE_ASSETS_ROOT: root },
          }),
        )
      : await service.cleanup({ apply });
    trace.push(report);
    assert.deepEqual(
      files(),
      [current, key(3), 'other.txt', ...(apply ? [] : [key(1), key(2)])].sort(),
    );
    assert.equal((await db.query('select * from profile_assets')).rowCount, apply ? 1 : 2);
  }
}
