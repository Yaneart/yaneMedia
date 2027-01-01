const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const tls = require('node:tls');
const { Agent } = require('undici');
const web = require('/web.cjs');
const { hashToken } = require('../../src/auth/token');
const http = global.fetch;

exports.receiver = receiver;
function receiver(letters, production, reset = false) {
  const options = { key: readFileSync('/smtp/key.pem'), cert: readFileSync('/smtp/cert.pem') };
  function secure(socket) {
    const reply = (line) => socket.write(line + '\r\n');
    let data,
      to,
      auth = false;
    if (!production) reply('220 localhost ESMTP');
    require('node:readline')
      .createInterface({ input: socket, crlfDelay: Infinity })
      .on('line', (line) => {
        if (data && line !== '.') return data.push(line);
        if (line === '.') {
          const raw = data.join('\n');
          const plain = raw
            .split(/Content-Type: text\/plain/i)[1]
            .split(/\n\n([\s\S]*)/)[1]
            .split('\n--')[0];
          const text = /base64/i.test(raw.split(/Content-Type: text\/plain/i)[1].split('\n\n')[0])
            ? Buffer.from(plain, 'base64').toString()
            : plain
                .replace(/=\n/g, '')
                .replace(/=([0-9A-F]{2})/g, (_, b) => String.fromCharCode(parseInt(b, 16)));
          if (reset) {
            data = null;
            if (to === 'tg@example.org') {
              letters.push({ rejected: true });
              return reply('550 refused');
            }
            const subject = raw
              .replace(/\n[ \t]+/g, ' ')
              .match(/^Subject: (.*)$/im)[1]
              .replace(/=\?utf-8\?b\?([^?]+)\?=/gi, (_, bytes) =>
                Buffer.from(bytes, 'base64').toString(),
              );
            letters.push({ to, text, subject });
            return reply('250 accepted');
          }
          letters.push({ to, text });
          data = null;
          reply(
            letters.length === 1 ||
              to === 'rejected-add@example.org' ||
              (to === 'reject@example.org' && letters.filter((l) => l.to === to).length === 2)
              ? '550 refused'
              : '250 accepted',
          );
        } else if (line.startsWith('EHLO ')) reply('250-localhost\r\n250 AUTH PLAIN');
        else if (line.startsWith('AUTH PLAIN ')) {
          auth = Buffer.from(line.slice(11), 'base64').toString().endsWith('\0fixture\0fixture');
          reply(auth ? '235 OK' : '535 denied');
        } else if (auth && line === 'MAIL FROM:<test@example.org>') reply('250 OK');
        else if (auth && line.startsWith('RCPT TO:')) {
          to = line.match(/<([^>]+)>/)[1];
          reply('250 OK');
        } else if (auth && line === 'DATA') {
          data = [];
          reply('354 go');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else reply('500 rejected');
      });
  }
  if (!production) return tls.createServer(options, secure).listen(465, '127.0.0.1');
  return require('node:net')
    .createServer((socket) => {
      socket.write('220 localhost ESMTP\r\n');
      const lines = require('node:readline').createInterface({
        input: socket,
        crlfDelay: Infinity,
      });
      lines.on('line', (line) => {
        if (line.startsWith('EHLO ')) socket.write('250-localhost\r\n250 STARTTLS\r\n');
        else if (line === 'STARTTLS') {
          lines.close();
          socket.write('220 ready\r\n');
          secure(
            new tls.TLSSocket(socket, {
              isServer: true,
              secureContext: tls.createSecureContext(options),
            }),
          );
        } else socket.end('530 STARTTLS required\r\n');
      });
    })
    .listen(1587, '127.0.0.1');
}

exports.history = async function ({ db, pilot, missing, base, proxy, origin, production }) {
  const letters = [],
    trace = [];
  const smtp = receiver(letters, production);
  await once(smtp, 'listening');
  const agents = [1, 2, 3, 4, 5].map((n) => new Agent({ localAddress: '127.0.0.' + n }));
  const email = 'case@example.org',
    password = '  PaSs e\u0301  ';
  const fields = { displayName: ' Test ', email: ' CASE@Example.org ', password, role: 'admin' };
  const reg = 'register',
    send = 'resend-verification',
    verify = 'verify-email';
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  async function post(path, body, status, agent = 0, direct = false, csrf = true) {
    const response = await http(
      (direct ? (pilot ? base.replace(':3100', ':3200') : base) : proxy) + '/auth/' + path,
      {
        method: 'POST',
        dispatcher: agents[agent],
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          'X-Forwarded-For': '192.0.2.' + (trace.length + 1),
          'X-Yanemedia-Csrf': csrf ? '1' : '0',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!direct) assert.equal(response.headers.get('x-pilot-owner'), pilot ? 'axum' : 'nest');
    if (Array.isArray(status)) {
      assert(status.includes(response.status));
      status = response.status;
    } else assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    const json = await response.json();
    if (status === 429) assert(Number(response.headers.get('retry-after')) > 0);
    else if (csrf)
      assert.equal(Number(response.headers.get('x-ratelimit-limit')), path === send ? 3 : 5);
    if (status === 201) {
      assert(Number.isFinite(Date.parse(json.data.user.createdAt)));
      json.data.user.createdAt = 'date';
    }
    trace.push([path, status, json]);
    return json;
  }
  try {
    if (missing) {
      global.fetch = (url, init) => http(url.replace(base, proxy), init);
      assert.deepEqual(await web.getTelegramStatus(), { enabled: false });
      await post('telegram/start', { mode: 'login' }, 503);
      await post(reg, { ...fields, email: 'missing@example.org' }, 503);
      const old = await rows('select * from email_verification_tokens order by token_hash');
      await post(send, { email: 'race@example.org' }, 503);
      assert.deepEqual(
        await rows('select * from email_verification_tokens order by token_hash'),
        old,
      );
      assert.equal((await rows("select from users where email='missing@example.org'")).length, 0);
      global.fetch = (url, init) => http(url.replace(base, proxy), init);
      const verified = 'return@example.org';
      assert.equal((await web.login({ email: verified, password })).user.email, verified);
      assert.equal(letters.length, 0);
      return trace;
    }
    await post(reg, fields, 403, 0, false, false);
    await post(reg, { ...fields, displayName: 'Name♡' }, 400);
    await post(reg, { ...fields, password: '123456❤️' }, 400);
    await post(reg, { ...fields, email: 'bad' }, 400);
    await post(reg, fields, 503);
    assert.equal(letters.length, 1);
    await post(send, { email }, 200);
    assert.equal(letters.length, pilot ? 2 : 1);
    console.log('SMTP attempts after rejection and immediate retry', letters.length);
    await post(reg, fields, 409);
    await post(reg, fields, 429);
    await post(reg, fields, pilot ? 409 : 429, 1);
    trace.pop();
    console.log('second client behind Caddy', pilot ? 409 : 429);
    // Direct clients cannot obtain fresh buckets by rotating X-Forwarded-For.
    const race = { ...fields, email: 'race@example.org' };
    const start = trace.length;
    const pair = await Promise.all([1, 2].map(() => post(reg, race, [201, 409], 2, true)));
    assert.equal(pair.filter((r) => r.data).length, 1);
    trace.push(...trace.splice(start).sort((a, b) => a[1] - b[1]));
    for (let i = 0; i < 3; i++) await post(reg, race, 409, 2, true);
    await post(reg, race, 429, 2, true);
    assert.equal(letters.length, pilot ? 3 : 2);
    const account = async (address) =>
      (
        await rows(
          `select u.id,handle,role,display_name,email,password_hash,
      email_verified_at is not null verified, t.token_hash,
      extract(epoch from t.expires_at-t.created_at)::int ttl
      from users u join shared_watching s on u.id=s.user_id
      left join email_verification_tokens t on u.id=t.user_id where email=$1`,
          [address],
        )
      )[0];
    const user = await account(email);
    assert.equal(user.handle, require('../../src/users/handle').createInitialHandle(user.id));
    assert(
      user.display_name === 'Test' && user.role === 'user' && !user.verified && user.ttl === 86400,
    );
    assert(/^\$argon2id\$v=19\$m=19456,(?:t=2,p=1|p=1,t=2)\$/.test(user.password_hash));
    assert(await require('../../src/auth/password').verifyPassword(user.password_hash, password));
    function token(address) {
      const mail = letters.findLast((l) => l.to === address);
      const line = mail.text
        .split(/\r?\n/)
        .find((l) => l.startsWith(origin + '/verify-email#token='));
      const value = line.split('#token=')[1];
      assert(/^[\w-]{43}$/.test(value));
      return value;
    }
    const first = token(race.email);
    assert.equal(hashToken(first), (await account(race.email)).token_hash);
    const before = letters.length;
    await post(send, race, 200, 2, true);
    assert.equal(letters.length, before);
    await rows(
      "update email_verification_tokens set created_at=now()-interval '61 seconds' where token_hash=$1",
      [hashToken(first)],
    );
    await Promise.all([1, 2].map(() => post(send, race, 200, 2, true)));
    assert.equal(letters.length, before + 1);
    await post(send, race, 429, 2, true);
    const second = token(race.email);
    assert.notEqual(first, second);
    await post(verify, { token: first }, 400);
    await rows('update email_verification_tokens set expires_at=now() where token_hash=$1', [
      hashToken(second),
    ]);
    await post(verify, { token: second }, 400);
    assert.equal((await account(race.email)).verified, false);
    const accepted = token(email);
    assert.equal(hashToken(accepted), user.token_hash);
    const offset = trace.length;
    await Promise.all([1, 2].map(() => post(verify, { token: accepted }, [200, 400])));
    trace.push(...trace.splice(offset).sort((a, b) => a[1] - b[1]));
    assert.deepEqual(
      trace.slice(offset).map((r) => r[1]),
      [200, 400],
    );
    assert.equal((await account(email)).token_hash, null);
    await post(verify, { token: accepted }, 400);
    await post(send, { email }, 200);
    await post(send, { email: 'unknown@example.org' }, 200);
    assert.equal(letters.length, before + 1);
    await post(reg, fields, 409, 1, true);
    // Use a separate address for the Web flow so the exhausted Nest proxy bucket is irrelevant.
    global.fetch = (url, init) =>
      http(pilot ? url.replace(':3100', ':3200') : url, { ...init, dispatcher: agents[1] });
    const third = 'web@example.org';
    assert.equal((await web.register({ ...fields, email: third })).user.email, third);
    await web.resendVerification({ email: third });
    assert.equal(letters.length, before + 2);
    const link = token(third);
    await rows(
      "update email_verification_tokens set pending_email='pending@example.org' where token_hash=$1",
      [hashToken(link)],
    );
    await assert.rejects(web.verifyEmail({ token: link }), (e) => e.status === 400);
    assert.equal((await account(third)).token_hash, hashToken(link));
    await rows('update email_verification_tokens set pending_email=null where token_hash=$1', [
      hashToken(link),
    ]);
    // Roll back to Nest with a live pilot link, then switch with a live Nest link.
    global.fetch = (url, init) => http(url, { ...init, dispatcher: agents[3] });
    assert.deepEqual(await web.verifyEmail({ token: link }), { success: true });
    assert.equal((await account(third)).verified, true);
    assert.equal(letters.length, before + 2);
    const fourth = 'return@example.org';
    await web.register({ ...fields, email: fourth });
    await post(verify, { token: token(fourth) }, 200, 3, true);
    assert.equal((await account(fourth)).verified, true);
    assert.equal(letters.length, before + 3);
    await post(reg, { ...fields, email: '😀@example.org' }, 400, 4, true);
    const retry = 'reject@example.org';
    await post(reg, { ...fields, email: retry }, 201, 4, true);
    const old = token(retry);
    await rows(
      "update email_verification_tokens set created_at=now()-interval '61 seconds' where token_hash=$1",
      [hashToken(old)],
    );
    const prior = await rows('select * from email_verification_tokens where token_hash=$1', [
      hashToken(old),
    ]);
    await post(send, { email: retry }, 503, 4, true);
    assert.equal(letters.length, before + 5);
    const restored = await rows('select * from email_verification_tokens where token_hash=$1', [
      hashToken(old),
    ]);
    assert.deepEqual(restored, pilot ? prior : []);
    await post(verify, { token: old }, pilot ? 200 : 400, 4, true);
    trace.pop();
    assert.equal((await account(retry)).verified, pilot);
    // Abort while PostgreSQL is holding the write. The single mail must still arrive.
    const disconnected = 'disconnect@example.org';
    const controller = new AbortController();
    const wait = require('node:timers/promises').setTimeout;
    await rows('begin');
    try {
      await rows('lock table email_verification_tokens in access exclusive mode');
      const pending = http((pilot ? base.replace(':3100', ':3200') : base) + '/auth/register', {
        method: 'POST',
        dispatcher: agents[4],
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Yanemedia-Csrf': '1' },
        body: JSON.stringify({ ...fields, email: disconnected }),
      });
      for (let i = 0; ; i++) {
        assert(i < 200);
        if (
          (
            await rows(
              "select from pg_locks where relation='email_verification_tokens'::regclass and not granted",
            )
          ).length
        )
          break;
        await wait(25);
      }
      controller.abort();
      await assert.rejects(pending, (e) => e.name === 'AbortError');
      await wait(100);
    } finally {
      await rows('rollback');
    }
    for (let i = 0; letters.length === before + 5; i++) {
      assert(i < 200);
      await wait(25);
    }
    assert.equal(letters.length, before + 6);
    assert.equal((await account(disconnected)).token_hash, hashToken(token(disconnected)));
    // Express accepts a trailing slash. It must not open a second route to Nest.
    for (const path of ['login', reg, send, verify]) {
      const denied = await http(proxy + '/auth/' + path + '/', { method: 'POST' });
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('x-pilot-owner'), pilot ? 'axum' : 'nest');
      assert.equal(denied.headers.get('set-cookie'), null);
    }
    await post('login', fields, 403, 0, false, false);
    global.fetch = http;
    await require('./login.cjs')({ rows, pilot, proxy, base, production, fields, fourth, trace });
    await require('./telegram.cjs')({
      rows,
      pilot,
      proxy,
      base,
      production,
      trace,
      origin,
      letters,
      password,
    });
    return trace;
  } finally {
    global.fetch = http;
    smtp.close();
    await Promise.all(agents.map((a) => a.close()));
  }
};
