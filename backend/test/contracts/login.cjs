const assert = require('node:assert/strict');
const { Agent } = require('undici');
const { setTimeout: wait } = require('node:timers/promises');
const { hashToken, isToken } = require('../../src/auth/token');
const web = require('/web.cjs');
const http = global.fetch;

module.exports = async function ({ rows, pilot, proxy, base, mode, fields, fourth, trace }) {
  const rollback = proxy.replace(':18180', ':18181');
  const direct = pilot ? base.replace(':3100', ':3200') : base;
  const agents = [6, 7, 8, 9].map((n) => new Agent({ localAddress: '127.0.0.' + n }));
  const email = fields.email.trim().toLowerCase();
  const sessions = () => rows('select * from sessions order by token_hash');
  let attempt = 0;
  async function login(target, ip, status, payload = fields, record = true) {
    const prior = await sessions();
    const rust = pilot && target !== rollback;
    let cookie;
    global.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-yanemedia-csrf'), '1');
      headers.set('x-forwarded-for', '192.0.2.' + ++attempt);
      headers.set('x-yanemedia-proxy', 'spoofed');
      const res = await http(url.replace(base, target), {
        ...init,
        headers,
        dispatcher: agents[ip],
        signal: AbortSignal.timeout(10000),
      });
      if (target !== direct) assert.equal(res.headers.get('x-pilot-owner'), rust ? 'axum' : 'nest');
      assert.equal(res.status, status);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const json = await res.clone().json();
      if (status === 429) {
        const retry = Number(res.headers.get('retry-after'));
        assert(retry > 0 && retry <= 60);
      } else assert.equal(res.headers.get('x-ratelimit-limit'), '5');
      const cookies = res.headers.getSetCookie();
      assert.equal(cookies.length, status === 200 ? 1 : 0);
      if (status === 200) {
        const [pair, ...attrs] = cookies[0].split('; ');
        cookie = pair;
        const [key, token] = pair.split('=');
        assert(key === 'yanemedia_session' && isToken(token));
        const expires = Date.parse(attrs.find((a) => a.startsWith('Expires=')).slice(8));
        assert.deepEqual(
          attrs.filter((a) => !a.startsWith('Expires=')).sort(),
          [
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            ...(rust && mode === 'public' ? ['Secure'] : []),
          ].sort(),
        );
        const [session] = await rows('select * from sessions where token_hash=$1', [
          hashToken(token),
        ]);
        assert(Math.abs(session.expires_at - expires) < 1000);
        assert(Math.abs(expires - Date.now() - (mode === 'public' ? 7 : 30) * 86400000) < 5000);
        const [u] = await rows('select * from users where id=$1', [session.user_id]);
        assert.equal(u.email, payload.email.trim().toLowerCase());
        assert.deepEqual(json, {
          data: {
            user: {
              email: u.email,
              displayName: u.display_name,
              createdAt: u.created_at.toISOString(),
              ...(u.role === 'admin' ? { canManagePlaybackAds: true } : {}),
              ...(u.registered_with_telegram ? { accountKey: u.id } : {}),
            },
          },
        });
      } else {
        if (status === 401) assert.equal(json.error.code, 'AUTH_REQUIRED');
        if (status === 403)
          assert.equal(
            json.error.code,
            payload.email === fields.email ? 'ACCOUNT_BANNED' : 'ACTION_FORBIDDEN',
          );
        if (record) trace.push(['login', status, json]);
      }
      return res;
    };
    const call = web.login(payload);
    if (status === 200) {
      await call;
      return { cookie };
    }
    await assert.rejects(
      call,
      (e) => e.status === status && (status !== 429 || e.retryAfterMs > 0),
    );
    assert.deepEqual(await sessions(), prior);
  }
  try {
    await login(proxy, 0, 400, { ...fields, password: '123456❤️' });
    await login(proxy, 0, 401, { ...fields, email: 'unknown@example.org' });
    await login(proxy, 0, 401, { ...fields, password: 'incorrect' });
    await login(proxy, 0, 403, { ...fields, email: 'disconnect@example.org' });
    const a = await login(proxy, 0, 200);
    await login(proxy, 0, 429);
    await login(proxy, 1, pilot ? 200 : 429, { ...fields, email: fourth }, false);
    console.log('login second IP via Caddy', pilot ? 200 : 429);
    await rows(
      "update users set role='admin', registered_with_telegram=true,banned_at=now() where email=$1",
      [email],
    );
    await login(direct, 2, 403);
    await rows("update users set banned_until=now()+interval '1 day' where email=$1", [email]);
    await login(direct, 2, 403);
    await login(direct, 2, 401, { ...fields, password: 'incorrect' });
    await rows("update users set banned_until=now()-interval '1 day' where email=$1", [email]);
    const b = await login(direct, 2, 200);
    await login(direct, 2, 200, { ...fields, email: fourth });
    await login(direct, 2, 429);
    if (pilot) {
      const c = await login(rollback, 0, 200);
      assert.equal(new Set([a.cookie, b.cookie, c.cookie]).size, 3);
      for (const { cookie } of [a, b, c])
        for (const target of [proxy, rollback]) {
          global.fetch = (url, init) =>
            http(url.replace(base, target), { ...init, headers: { cookie } });
          const { user } = await web.me();
          assert(user.email === email && user.canManagePlaybackAds && user.accountKey);
        }
      for (let i = 0; i < 4; i++)
        await login(rollback, 0, 401, { ...fields, password: 'incorrect' }, false);
      await login(rollback, 1, 429, fields, false);
    }
    await login(direct, 3, 401, { ...fields, email: 'a@example.இலங்கை' });
    // Hold the password change open until login tries to lock the user after verification.
    await rows('begin');
    await rows('update users set password_hash=$1 where email=$2', [
      await require('../../src/auth/password').hashPassword('replacement'),
      email,
    ]);
    const pending = login(direct, 3, pilot ? 401 : 200, fields, false);
    // Observe both promises immediately, including unexpected early failures.
    await Promise.all([
      pending,
      (async () => {
        for (let i = 0; ; i++) {
          assert(i < 300);
          if (
            (
              await rows(
                'select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))',
              )
            ).length
          )
            break;
          await wait(20);
        }
        await rows('commit');
      })(),
    ]);
    console.log('old password after concurrent change', pilot ? 401 : 200);
  } finally {
    global.fetch = http;
    await Promise.all(agents.map((a) => a.close()));
  }
};
