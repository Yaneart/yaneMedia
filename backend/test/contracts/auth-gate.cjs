// Isolated Caddy forward_auth fixture. One window per operation across reloads.
const { createServer } = require('node:http');
const { parse } = require('cookie');
const { hashToken, isToken } = require('../../src/auth/token');
const { SESSION_COOKIE_NAME } = require('../../src/auth/session-cookie');

const operations = new Map([
  ['POST /auth/login', 5],
  ['POST /auth/register', 5],
  ['POST /auth/verify-email', 5],
  ['POST /auth/resend-verification', 3],
  ['POST /auth/email/add', 3],
  ['POST /auth/email/confirm', 5],
  ['POST /auth/telegram/start', 5],
  ['GET /profile/handle-availability', 5],
  ['PUT /profile/avatar', 5],
  ['PATCH /profile', 10],
  ['PATCH /profile/settings', 10],
  ['PUT /profile/kids-pin', 5],
  ['DELETE /profile/kids-pin', 5],
  ['POST /profile/kids-pin/verify', 5],
]);

module.exports = function gate(rows, origin) {
  const windows = new Map();
  return createServer(async ({ headers: h }, res) => {
    try {
      const path = decodeURIComponent(h['x-forwarded-uri'].split('?')[0])
        .toLowerCase()
        .replace(/^\/api\/v1/, '')
        .replace(/\/$/, '');
      const method = h['x-forwarded-method'];
      const rating = /^\/media\/[^/]+\/rating$/.test(path) && ['PUT', 'DELETE'].includes(method);
      const operation = rating
        ? method + ' rating'
        : (method === 'HEAD' ? 'GET' : method) + ' ' + path;
      const limit = rating ? 30 : operations.get(operation);
      const pass = () => res.writeHead(204).end();
      if (!limit) return pass();
      // Leave CSRF and missing-session errors to the actual handler.
      if (
        !['GET', 'HEAD'].includes(method) &&
        (h['x-yanemedia-csrf'] !== '1' ||
          (h.origin !== undefined && h.origin !== origin) ||
          h['sec-fetch-site'] === 'cross-site')
      )
        return pass();
      let owner = h['x-forwarded-for'];
      const profile = path.startsWith('/profile');
      if (rating || profile || path.startsWith('/auth/email/')) {
        const token = parse(h.cookie ?? '')[SESSION_COOKIE_NAME]?.replace(/^"(.*)"$/, '$1');
        if (!isToken(token)) return pass();
        const [session] = await rows(
          `select s.user_id from sessions s join users u on u.id=s.user_id
          where s.token_hash=$1 and s.expires_at>now()
          and (u.banned_at is null or u.banned_until<=now())
          and (u.email_verified_at is not null or u.telegram_subject is not null)`,
          [hashToken(token)],
        );
        if (!session) return pass();
        if (rating || profile) owner = session.user_id;
      }
      const key = operation + ' ' + owner;
      const ttl = limit === 10 || path === '/profile/avatar' ? 600000 : 60000;
      const now = performance.now();
      const hits = (windows.get(key) ?? []).filter((t) => now - t < ttl);
      if (hits.length >= limit) {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Pilot-Owner': 'gate',
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'Retry-After',
          'Retry-After': Math.ceil((hits[0] + ttl - now) / 1000),
        });
        return res.end(
          JSON.stringify({
            error: { code: 'RATE_LIMITED', message: 'ThrottlerException: Too Many Requests' },
          }),
        );
      }
      windows.set(key, [...hits, now]);
      pass();
    } catch {
      res.writeHead(503).end();
    }
  });
};
