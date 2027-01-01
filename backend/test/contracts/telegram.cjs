const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { Agent } = require('undici');
const web = require('/web.cjs');
const http = global.fetch;
const issuer = 'https://oauth.telegram.org';
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function provider(origin, codes) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
  return require('node:https')
    .createServer(
      { key: readFileSync('/smtp/key.pem'), cert: readFileSync('/smtp/cert.pem') },
      async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/.well-known/jwks.json')
          return res.end(
            JSON.stringify({
              keys: [
                jwk,
                { kty: 'EC', alg: 'ES256K', crv: 'secp256k1', kid: 'other', x: 'x', y: 'y' },
              ],
            }),
          );
        assert(req.url === '/token' && req.method === 'POST');
        assert(
          req.headers.authorization === 'Basic ' + Buffer.from('123:fixture').toString('base64'),
        );
        let body = '';
        for await (const chunk of req) body += chunk;
        const p = new URLSearchParams(body);
        assert(p.get('client_id') === '123' && p.get('grant_type') === 'authorization_code');
        assert(p.get('redirect_uri') === origin + '/api/v1/auth/telegram/callback');
        const code = p.get('code'),
          flow = codes.get(code);
        if (!flow) {
          res.statusCode = 400;
          return res.end('{}');
        }
        codes.delete(code);
        assert(
          createHash('sha256').update(p.get('code_verifier')).digest('base64url') ===
            flow.challenge,
        );
        const now = Math.floor(Date.now() / 1000);
        const raw =
          encode({ alg: 'RS256', kid: 'test' }) +
          '.' +
          encode({
            iss: issuer,
            aud: '123',
            sub: 'first',
            iat: now,
            exp: now + 600,
            name: '  Te\u200blegram ',
            ...flow.claims,
          });
        const signature = sign('RSA-SHA256', Buffer.from(raw), privateKey);
        if (flow.claims.invalid) signature[0] ^= 1;
        res.end(JSON.stringify({ id_token: raw + '.' + signature.toString('base64url') }));
      },
    )
    .listen(443, '127.0.0.1');
}

module.exports = async function ({
  rows,
  pilot,
  proxy,
  base,
  production,
  trace,
  origin,
  letters,
  password,
}) {
  const codes = new Map(),
    server = provider(origin, codes);
  await once(server, 'listening');
  const direct = pilot ? base.replace(':3100', ':3200') : base;
  const rollback = proxy.replace(':18180', ':18181');
  const agents = [10, 11, 12, 13, 14, 15].map((n) => new Agent({ localAddress: '127.0.0.' + n }));
  let seq = 0;
  async function call(fn, status, cookie = '', target = proxy, ip = 0) {
    let res;
    global.fetch = async (url, init) => {
      const headers = new Headers(init.headers);
      if (cookie) headers.set('cookie', cookie);
      res = await http(url.replace(base, target), { ...init, headers, dispatcher: agents[ip] });
      return res.clone();
    };
    const value = status >= 400 ? await fn().catch(() => null) : await fn();
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    if (target === proxy || target === rollback)
      assert.equal(
        res.headers.get('x-pilot-owner'),
        pilot && target !== rollback ? 'axum' : 'nest',
      );
    const json =
      status >= 400
        ? await res
            .clone()
            .json()
            .catch(() => null)
        : null;
    trace.push([status, json]);
    return { value, cookies: res.headers.getSetCookie() };
  }
  async function start(kind, cookie = '', path = '/movie?x=1#part', target = proxy, ip = 0) {
    const { value, cookies } = await call(
      () => web.startTelegram(kind, path, 'rating'),
      200,
      cookie,
      target,
      ip,
    );
    const url = new URL(value.url),
      p = url.searchParams;
    assert.equal(url.origin + url.pathname, issuer + '/auth');
    assert.equal(p.get('redirect_uri'), origin + '/api/v1/auth/telegram/callback');
    assert(
      p.get('scope') === 'openid profile' &&
        p.get('response_type') === 'code' &&
        p.get('client_id') === '123' &&
        p.get('code_challenge_method') === 'S256',
    );
    assert(
      cookies.length === 1 &&
        cookies[0].includes('HttpOnly') &&
        cookies[0].includes('Max-Age=600') &&
        cookies[0].includes('SameSite=Lax'),
    );
    const secure = pilot && production && target !== rollback && target !== base;
    assert(
      cookies[0].startsWith((secure ? '__Host-' : '') + 'yanemedia_telegram=') &&
        cookies[0].includes('; Secure') === secure,
    );
    return {
      cookie: [cookies[0].split(';')[0], cookie].filter(Boolean).join('; '),
      state: p.get('state'),
      challenge: p.get('code_challenge'),
    };
  }
  async function callback(
    flow,
    dest,
    claims = {},
    target = proxy,
    badState = false,
    replay = false,
    skip = false,
  ) {
    const code = String(replay ? seq : ++seq);
    if (!replay) codes.set(code, { ...flow, claims });
    const res = await http(
      target + '/auth/telegram/callback?code=' + code + '&state=' + (badState ? 'bad' : flow.state),
      { headers: { cookie: flow.cookie }, redirect: 'manual' },
    );
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), origin + dest);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    if (target === proxy) assert.equal(res.headers.get('x-pilot-owner'), pilot ? 'axum' : 'nest');
    const cookies = res.headers.getSetCookie();
    assert.equal(
      cookies.some((c) => c.includes('yanemedia_telegram=;')),
      !badState,
    );
    const session = cookies.find((c) => c.startsWith('yanemedia_session='));
    assert.equal(!!session, !dest.includes('telegram='));
    if (!replay) assert.equal(codes.has(code), badState || skip);
    if (!Object.hasOwn(claims, 'azp')) trace.push([303, dest]);
    return session?.split(';')[0];
  }
  try {
    assert.deepEqual((await call(web.getTelegramStatus, 200)).value, { enabled: true });
    await call(() => web.startTelegram('link'), 401);
    await call(() => web.startTelegram('other'), 400);
    const flow = await start('login');
    const failure = '/login?telegram=error&returnTo=%2Fmovie%3Fx%3D1%23part&intent=rating';
    const success = '/movie?x=1&telegramIntent=rating#part';
    await callback(flow, '/login?telegram=error', {}, proxy, true);
    for (const claims of [
      { invalid: true },
      { iat: 1 },
      { exp: 1 },
      { iss: 'wrong' },
      { aud: 'other' },
      { sub: '' },
      { aud: ['123', 'other'] },
    ])
      await callback(flow, failure, claims);
    const session = await callback(flow, success);
    await callback(flow, failure, {}, proxy, false, true);
    const account = (await call(web.me, 200, session, rollback)).value.user;
    assert(account.email === null && account.accountKey && account.displayName === 'Telegram');
    for (const azp of ['wrong', null]) await callback(flow, pilot ? failure : success, { azp });
    const other = await callback(flow, success, { sub: 'second', name: '😀' });
    assert.equal((await call(web.me, 200, other)).value.user.displayName, 'Пользователь Telegram');
    await rows("update users set banned_at=now() where telegram_subject='second'");
    await callback(flow, failure.replace('=error', '=blocked'), { sub: 'second' });
    await rows("update users set banned_at=null where telegram_subject='second'");
    const link = await start('link', session);
    await callback(link, '/profile?telegram=conflict', { sub: 'second' });
    await callback(link, '/profile?telegram=linked');
    const safe = await start('login', '', '//outside.example');
    await callback(safe, '/?telegramIntent=rating');
    await call(() => web.startTelegram('login'), 429);
    if (!production) {
      await callback(flow, success, {}, rollback);
      await callback(await start('login', '', '/', base, 4), '/?telegramIntent=rating');
    }
    const existing = (
      await call(
        () => web.login({ email: 'case@example.org', password: 'replacement' }),
        200,
        '',
        base,
        3,
      )
    ).cookies[0].split(';')[0];
    const attach = await start('link', existing, '/profile', direct, 3);
    await callback(attach, '/profile?telegram=conflict');
    await callback(attach, '/profile?telegram=linked', { sub: 'third' });
    assert.equal(
      (await rows("select email from users where telegram_subject='third'"))[0].email,
      'case@example.org',
    );
    const switched = { ...attach, cookie: attach.cookie.replace(existing, session) };
    await callback(switched, '/profile?telegram=error', {}, proxy, false, false, true);
    await rows('delete from sessions where token_hash=$1', [
      require('../../src/auth/token').hashToken(existing.split('=')[1]),
    ]);
    await callback(attach, '/profile?telegram=error', { sub: 'third' });
    const email = 'pending@example.org',
      add = () => web.addEmail({ email, password });
    await call(add, 401);
    await call(add, 200, session);
    const token = () =>
      letters
        .at(-1)
        .text.split(origin + '/verify-email?add=1#token=')[1]
        .slice(0, 43);
    const first = token();
    await call(add, 429, session);
    await call(add, 200, other);
    const second = token();
    assert(first !== second);
    const confirm = () => web.confirmAddedEmail({ token: first });
    await call(confirm, 401);
    await call(confirm, 400, other);
    const confirmDirect = (cookie, token, ip) =>
      http(direct + '/auth/email/confirm', {
        method: 'POST',
        headers: { cookie, 'X-YaneMedia-CSRF': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        dispatcher: agents[ip],
      });
    const results = await Promise.all([
      confirmDirect(session, first, 1),
      confirmDirect(other, second, 2),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const winner = results[0].ok ? session : other;
    await call(
      () => web.confirmAddedEmail({ token: winner === session ? first : second }),
      400,
      winner,
    );
    assert.equal((await call(web.me, 200, winner, rollback)).value.user.email, email);
    assert.equal(
      (await call(() => web.login({ email, password }), 200, '', base, 5)).value.user.email,
      email,
    );
    assert.equal(
      (await rows('select from email_verification_tokens where pending_email=$1', [email])).length,
      1,
    );
    // After SMTP 550, the previous pending address and password must still match.
    const loser = winner === session ? other : session;
    await rows(
      "update email_verification_tokens set created_at=now()-interval '2 minutes' where pending_email=$1",
      [email],
    );
    const pending = () =>
      rows('select * from email_verification_tokens where pending_email=$1', [email]);
    const prior = await pending();
    await call(
      () => web.addEmail({ email: 'rejected-add@example.org', password: 'new password' }),
      503,
      loser,
      direct,
      4,
    );
    assert.deepEqual(await pending(), pilot ? prior : []);
    assert.equal(
      (
        await rows(
          "select from email_verification_tokens where pending_email='rejected-add@example.org'",
        )
      ).length,
      0,
    );
    console.log(
      'Telegram OIDC, link, email race passed; wrong azp',
      pilot ? 'rejected' : 'accepted',
    );
  } finally {
    global.fetch = http;
    server.close();
    server.closeAllConnections();
    await Promise.all(agents.map((a) => a.close()));
  }
};
module.exports.provider = provider;
