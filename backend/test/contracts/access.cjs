const assert = require('node:assert/strict');
const { fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync, writeFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { prepare, connected, url } = require('./postgres.cjs');
const { isToken } = require('../../src/auth/token');
const { Agent } = require('undici');
const playbackSwitch = process.argv[2] === '--playback-switch';
const discovery =
  (playbackSwitch || process.argv[2] === '--discovery') && require('./discovery.cjs');
const roomSwitch = process.argv[2] === '--room-switch';
const roomWeb = roomSwitch || process.argv[2] === '--room-web';
const origin = roomWeb
  ? readFileSync('/output/origin', 'utf8')
  : discovery
    ? 'https://127.0.0.1:18443'
    : 'http://localhost:5173';
const base = 'http://127.0.0.1:3100/api/v1';
const session = 'yanemedia_session';
const flow = 'yanemedia_telegram';
const http = discovery ? discovery.http : global.fetch;
const proxy = base.replace(':3100/', ':18180/');
const handover = process.argv[2] === '--library-switch';
const social = process.argv[2] === '--community-switch';
const switching =
  roomSwitch || playbackSwitch || social || handover || process.argv[2] === '--auth-switch';
const community = process.argv[2] === '--community';
const adStatistics = process.argv[2] === '--ad-statistics';
const adSettings = adStatistics || process.argv[2] === '--ad-settings';
const videos = adSettings || process.argv[2] === '--ad-videos';
const playback = discovery || videos || process.argv[2] === '--playback';
const sessions = process.argv[2] === '--sessions';
const registration = process.argv[2] === '--registration';
const browser = roomWeb || handover || process.argv[2] === '--library-web';
const avatars = process.argv[2] === '--avatars';
const profiles = process.argv[2] === '--profiles';
const notifications =
  (social || process.argv[2] === '--notifications') && require('./notifications.cjs');
const rooms = process.argv[2] === '--rooms';
const roomSync = process.argv[2] === '--room-sync';
const roomChat = process.argv[2] === '--room-chat';
const roomVoice = process.argv[2] === '--room-voice';
const roomAccess = roomVoice || roomChat || roomSync || process.argv[2] === '--room-access';
const life = roomAccess
  ? require('./room-access.cjs')
  : process.argv[2] === '--room-life' && require('./room-life.cjs');
const friends = roomWeb || life || Boolean(notifications) || process.argv[2] === '--friends';
const accounts = process.argv[2] === '--accounts';
const moderation = accounts || process.argv[2] === '--moderation';
const comments = process.argv[2] === '--comments';
const reviews = process.argv[2] === '--reviews';
const library =
  moderation ||
  comments ||
  reviews ||
  rooms ||
  friends ||
  avatars ||
  profiles ||
  browser ||
  process.argv[2] === '--library';
let step = 'setup';

function expectedLimit(method, path) {
  if (notifications && path.endsWith('/comments')) return 10;
  if (accounts && method === 'POST' && path.endsWith('/comments')) return 10;
  if (moderation)
    return method === 'GET'
      ? path.startsWith('/profiles/')
        ? 60
        : 0
      : path === '/reports' || path === '/moderation/profile-change-requests'
        ? 5
        : 30;
  if (comments) return method === 'GET' || path.endsWith('/read') ? 0 : 10;
  if (reviews) return method !== 'GET' ? 10 : path.startsWith('/profiles/') ? 60 : 0;
  if (profiles) return 60;
  if (community) return path.startsWith('/profiles/') ? 60 : 0;
  if (library) return method !== 'GET' && path.endsWith('/rating') ? 30 : 0;
  if (path.startsWith('/admin/')) return 30;
  if (method === 'PATCH') return 10;
  if (
    ['/auth/resend-verification', '/auth/email/add', '/auth/request-password-reset'].includes(path)
  )
    return 3;
  if (path === '/profile/handle-availability') return 5;
  if (method === 'GET' || path === '/auth/logout') return 0;
  return 5;
}

const cookies = {
  '/auth/login': [[session, true]],
  '/auth/logout': [[session, false]],
  '/auth/telegram/start': [[flow, true]],
};

async function run(mode, copy, missing = false, production = true) {
  const settings = registration
    ? {
        TEST_SMTP: '1',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: production ? '1587' : '465',
        SMTP_USER: 'fixture',
        SMTP_PASSWORD: 'fixture',
        MAIL_FROM: missing ? '' : 'test@example.org',
        NODE_EXTRA_CA_CERTS: '/smtp/cert.pem',
        SSL_CERT_FILE: '/smtp/cert.pem',
      }
    : {};
  if (registration && production) settings.SESSION_TTL_DAYS = '7';
  if (!missing)
    Object.assign(settings, {
      TELEGRAM_CLIENT_ID: '123',
      TELEGRAM_CLIENT_SECRET: 'fixture',
      TELEGRAM_REDIRECT_URI: origin + '/api/v1/auth/telegram/callback',
    });
  const key = require('node:crypto').randomBytes(32).toString('hex');
  if (notifications && production) Object.assign(settings, notifications.settings);
  if (life) life.setup(settings);
  if (rooms || roomVoice || roomWeb) {
    if (rooms) writeFileSync('/fixture/clock', String(Date.now()));
    writeFileSync(
      '/fixture/turn',
      'static-auth-secret=' + (roomWeb ? readFileSync('/output/secret', 'utf8') : 'ab'.repeat(32)),
    );
    Object.assign(settings, {
      TEST_ROOMS: roomWeb ? '' : '1',
      TURN_HOST: roomWeb ? readFileSync('/output/relay', 'utf8') : 'relay.test',
      TURN_CONFIG_FILE: '/fixture/turn',
    });
  }
  if (roomSwitch) settings.TEST_ROOM_SWITCH = '1';
  if (comments) settings.TEST_COMMENTS = '1';
  if (process.argv[2] === '--friends') settings.TEST_FRIENDS = '1';
  if ((friends || sessions || accounts) && copy === 2)
    Object.assign(settings, { TEST_AXUM_SOCKET: '1', TEST_MANUAL_HEARTBEAT: '1' });
  const adsRoot = playback ? '/fixture/ads-' + copy : '/fixture/ads';
  if (discovery) Object.assign(settings, discovery.settings);
  else if (playback) settings.TEST_PLAYBACK = '1';
  if (community) settings.TEST_COMMUNITY = '1';
  if (library) settings.CURSOR_SECRET = require('node:crypto').randomBytes(32).toString('hex');
  const name = (production ? mode : 'test') + '_' + copy;
  if (!missing)
    await connected('postgres', (db) => db.query('create database ' + name + ' template fixture'));
  const root = avatars ? '/avatars/' + name : '/fixture/profile';
  const startNest = () =>
    fork(require.resolve('./nest.cjs'), [mode, '--access', name], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {
        ...process.env,
        PORT: '3100',
        DATABASE_URL: url + name,
        FRONTEND_ORIGIN: origin,
        MEDIA_ASSETS_ROOT: '/fixture/media',
        PROFILE_ASSETS_ROOT: root,
        PLAYBACK_AD_VIDEOS_ROOT: adsRoot,
        SMTP_HOST: 'localhost',
        SMTP_USER: 'fixture',
        SMTP_PASSWORD: 'fixture',
        MAIL_FROM: 'test@example.org',
        ...settings,
      },
    });
  const child = startNest();
  const pilot =
    switching || ((discovery || videos || library || sessions || registration) && copy === 2);
  const children = [child];
  let startOwner = startNest;
  const messages = [];
  child.on('message', (message) => messages.push(message));
  const smtp = sessions && pilot && require('./registration.cjs').receiver(messages, false, true);
  try {
    for (let i = 0; ; i++) {
      assert(child.connected && i < 200);
      if ((await http(base + '/health').catch(() => null))?.ok) break;
      await wait(100);
    }
    if (pilot) {
      startOwner = () =>
        spawn('/' + mode + '-server', [], {
          stdio: settings.TEST_FRIENDS ? ['ignore', 'pipe', 'ignore'] : 'ignore',
          env: {
            ...process.env,
            ...settings,
            ...(sessions && {
              SMTP_HOST: '127.0.0.1',
              SMTP_PORT: '465',
              SMTP_USER: 'fixture',
              SMTP_PASSWORD: 'fixture',
              MAIL_FROM: 'test@example.org',
              SSL_CERT_FILE: '/smtp/cert.pem',
            }),
            AUTH_PROXY_KEY: key,
            PLAYBACK_AD_VIDEOS_ROOT: adsRoot,
            NODE_ENV: discovery || (registration && production) ? 'production' : 'test',
            PORT: '3200',
            DATABASE_URL: url + name,
            FRONTEND_ORIGIN: origin,
            ...((social || avatars) && {
              PROFILE_ASSETS_ROOT: root,
              LD_LIBRARY_PATH: '/backend/node_modules/@img/sharp-libvips-linux-x64/lib',
            }),
            MEDIA_ASSETS_ROOT: '/fixture/media',
          },
        });
      if (roomSwitch)
        return await connected(name, (db) =>
          require('./room-switch.cjs')({
            db,
            children,
            startNest,
            startOwner,
            origin,
            proxy,
            session,
            key,
          }),
        );
      if (social)
        return await connected(name, (db) =>
          require('./community-switch.cjs')({
            db,
            children,
            startNest,
            startOwner,
            settings,
            origin,
            base,
            proxy,
            root,
            session,
            http,
          }),
        );
      if (!playbackSwitch) children.push(startOwner());
      if (settings.TEST_FRIENDS)
        require('node:readline')
          .createInterface({ input: children[1].stdout })
          .on('line', (line) => {
            if (line.startsWith('friend:')) messages.push(JSON.parse(line.slice(7)));
          });
    }
    if (discovery) {
      children.push(discovery.proxy(pilot && !playbackSwitch, key));
      await discovery.ready(origin);
    } else if (pilot || registration) {
      const caddy = spawn('caddy', ['run', '--config', 'test/contracts/Caddyfile'], {
        stdio: 'ignore',
        env: {
          ...process.env,
          AUTH_PROXY_KEY: key,
          PILOT: videos
            ? 'videos'
            : switching || !pilot
              ? 'nest'
              : notifications
                ? 'notifications'
                : accounts
                  ? 'accounts'
                  : moderation
                    ? 'moderation'
                    : comments
                      ? 'comments'
                      : reviews
                        ? 'reviews'
                        : friends
                          ? roomWeb
                            ? 'room-web'
                            : 'life'
                          : avatars
                            ? 'avatars'
                            : profiles
                              ? 'profiles'
                              : library
                                ? 'library'
                                : registration
                                  ? 'registration'
                                  : sessions
                                    ? 'life'
                                    : 'sessions',
        },
      });
      children.push(caddy);
      for (let i = 0; ; i++) {
        assert(i < 100 && children.every((p) => p.exitCode === null));
        const res = await http(proxy + '/auth/me', { headers: { connection: 'close' } }).catch(
          () => null,
        );
        if (res?.ok && res.headers.get('x-pilot-owner') === (pilot && !switching ? 'axum' : 'nest'))
          break;
        await wait(100);
      }
    }
    if (roomWeb)
      return await connected(name, (db) =>
        require('./room-bridge.cjs')(db, name, pilot ? proxy : base),
      );
    if (browser)
      return await connected(name, (db) =>
        require('./library-bridge.cjs')(
          db,
          name,
          pilot ? proxy : base,
          handover ? { children, origin } : null,
        ),
      );
    if (playback)
      return await connected(name, (db) =>
        require('./playback.cjs')({
          db,
          base,
          http,
          origin,
          session,
          adsRoot,
          videos,
          adSettings,
          adStatistics,
          discovery: discovery && {
            pilot: pilot && !playbackSwitch,
            handover: playbackSwitch && { children, startNest, startOwner, key },
            restart: async () => {
              const index = Number(pilot);
              children[index].kill('SIGKILL');
              await once(children[index], 'exit');
              children[index] = startOwner();
              await discovery.ready(origin);
            },
          },
          owner: discovery ? origin + '/api/v1' : pilot ? proxy : base,
        }),
      );
    if (avatars)
      return await connected(name, (db) =>
        require('./avatars.cjs')({
          db,
          root,
          pilot,
          base,
          proxy,
          origin,
          session,
          http,
          database: url + name,
        }),
      );
    if (registration)
      return await connected(name, (db) =>
        require('./registration.cjs').history({
          db,
          pilot,
          missing,
          base,
          proxy,
          origin,
          production,
        }),
      );
    return await connected(name, (db) =>
      history(mode, db, child, messages, pilot, children, key, settings.CURSOR_SECRET, async () => {
        const owner = children[Number(pilot)];
        owner.kill('SIGKILL');
        await once(owner, 'exit');
        children[Number(pilot)] = startOwner();
        for (let i = 0; i < 500; i++) {
          if (await http('http://127.0.0.1:3302/scan', { method: 'GET' }).catch(() => null)) return;
          await wait(50);
        }
        assert.fail('Notification worker did not restart');
      }),
    );
  } finally {
    if (smtp) smtp.close();
    global.fetch = http;
    for (const proc of children.reverse()) if (proc.kill()) await once(proc, 'exit');
  }
}

async function history(mode, db, child, messages, pilot, children, key, cursorSecret, restart) {
  let dispatcher;
  function changeAddress() {
    dispatcher = new Agent({ localAddress: '127.0.0.2' });
  }
  const trace = [];
  const devices = { a: {}, b: {}, tg: {}, guest: {} };
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const state = async () =>
    rows(`select display_name, email, role, email_verified_at is not null verified,
    banned_at is not null banned, telegram_subject is not null linked, password_hash is not null password_set,
    kids_pin_hash is not null pin, ratings_public, favorites_public, handle_changes,
    (select count(*)::int from sessions where user_id=u.id) sessions,
    exists(select from email_verification_tokens where user_id=u.id) verification,
    exists(select from password_reset_tokens where user_id=u.id) reset
    from users u order by display_name`);
  // Compare exact rows on denied requests, including opaque hashes. Never serialize these.
  const raw = () =>
    rows(`select (select jsonb_agg(u order by id) from users u),
    (select jsonb_agg(e order by id) from moderation_events e) audit,
    (select jsonb_agg(r order by id) from profile_change_requests r) requests,
    (select jsonb_agg(s order by token_hash) from sessions s) sessions,
    (select jsonb_agg(t order by token_hash) from email_verification_tokens t) verification,
    (select jsonb_agg(t order by token_hash) from password_reset_tokens t) reset`);
  const cookie = (jar) =>
    Object.entries(jar)
      .map(([k, v]) => k + '=' + v)
      .join('; ');
  const errors = {
    400: 'VALIDATION_FAILED',
    401: 'AUTH_REQUIRED',
    403: 'ACTION_FORBIDDEN',
    404: 'MEDIA_NOT_FOUND',
    429: 'RATE_LIMITED',
    500: 'INTERNAL_ERROR',
  };
  async function call(device, status, action, options = {}) {
    const jar = devices[device];
    const reviewState = () =>
      rows(
        `select (select jsonb_agg(r order by review_id) from reviews r) reviews,
        (select jsonb_agg(s order by id) from review_list_snapshots s) snapshots,
        (select jsonb_agg(i order by snapshot_id,position) from review_list_snapshot_items i) items,
        (select jsonb_agg(v order by user_id,media_ref) from ratings v) ratings`,
      );
    const reviewBefore =
      reviews && !options.difference && !options.merge && status >= 400
        ? await reviewState()
        : null;
    const before = status >= 400 || options.denied ? await raw() : null;
    const count = messages.filter((x) => x.to || x.hash).length;
    let record;
    global.fetch = async (url, init = {}) => {
      assert(url.startsWith(base + '/'));
      const path = new URL(url).pathname.slice('/api/v1'.length);
      const method = init.method ?? 'GET';
      step = mode + ' ' + trace.length + ' ' + device + ' ' + method + ' ' + path;
      const headers = new Headers(init.headers);
      if (moderation && path.startsWith('/profiles/') && !path.endsWith('/reviews'))
        assert.equal(init.credentials, undefined);
      else if (moderation || reviews || comments) {
        assert.equal(init.credentials, path.endsWith('/content') ? undefined : 'include');
      } else if (profiles) {
        assert.equal(init.credentials, path.endsWith('/ratings') ? 'same-origin' : undefined);
      } else if (community && path.startsWith('/profiles/')) {
        assert.equal(init.credentials, undefined);
      } else if (community || path.startsWith('/profile') || path === '/auth/me')
        assert.equal(init.credentials, 'include');
      if (method !== 'GET') {
        assert.equal(init.credentials, 'include');
        assert.equal(headers.get('x-yanemedia-csrf'), '1');
      }
      if (options.origin !== null) headers.set('Origin', options.origin ?? origin);
      if (options.cross) headers.set('Sec-Fetch-Site', 'cross-site');
      if (options.noCsrf) headers.delete('x-yanemedia-csrf');
      if (init.credentials === 'include' || options.redirect || profiles)
        headers.set('Cookie', cookie(jar));
      if (switching) headers.set('Connection', 'close');
      if (options.forwarded) headers.set('X-Forwarded-For', options.forwarded);
      // Nest keys by socket IP. Keep the second independent login bucket direct.
      const revoke =
        sessions &&
        (/^\/auth\/(logout|request-password-reset|reset-password)$/.test(path) ||
          path.endsWith('/account-ban'));
      const viaProxy =
        switching ||
        (pilot &&
          !options.direct &&
          (revoke || path === '/auth/me' || !dispatcher || options.forwarded));
      if (options.trailing) {
        const requestUrl = new URL(url);
        requestUrl.pathname += '/';
        url = requestUrl.href;
      }
      const response = await http(viaProxy ? url.replace(base, proxy) : url, {
        ...init,
        dispatcher: options.dispatcher ?? (options.forwarded && !pilot ? undefined : dispatcher),
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, status);
      if (status === 204) assert.equal(await response.text(), '');
      const h = response.headers;
      if (viaProxy)
        assert.equal(
          h.get('x-pilot-owner'),
          options.owner ??
            (revoke ||
            (library &&
              (moderation ||
                comments ||
                reviews ||
                friends ||
                path.startsWith('/history') ||
                path.startsWith('/favorites') ||
                path.startsWith('/continue-watching') ||
                path.startsWith('/media/') ||
                path.startsWith('/profile'))) ||
            path === '/auth/me' ||
            (!library && path.startsWith('/profile'))
              ? 'axum'
              : 'nest'),
        );
      if (options.owner === 'gate')
        assert.equal(h.get('access-control-expose-headers'), 'Retry-After');
      if (path === '/auth/me' || options.owner === 'gate') {
        assert.equal(h.get('access-control-allow-origin'), origin);
        assert.equal(h.get('access-control-allow-credentials'), 'true');
        assert.equal(h.get('etag'), null);
      }
      const changes = [];
      for (const entry of h.getSetCookie()) {
        const [pair, ...attrs] = entry.split('; ');
        const [key, value] = pair.split('=');
        assert(
          [session, flow].includes(key) &&
            attrs.includes('HttpOnly') &&
            attrs.includes('SameSite=Lax') &&
            attrs.includes('Path=/') &&
            !attrs.includes('Secure'),
        );
        const expires = Date.parse(attrs.find((x) => x.startsWith('Expires='))?.slice(8));
        if (value) {
          const ttl = key === session ? 2592000 : 600;
          assert(Math.abs((expires - Date.now()) / 1000 - ttl) < 5);
          if (key === session) assert(isToken(value));
          else assert(attrs.includes('Max-Age=600'));
          jar[key] = value;
        } else {
          assert.equal(expires, 0);
          delete jar[key];
        }
        changes.push([key, !!value]);
      }
      const limit = h.get('x-ratelimit-limit');

      const cache = h.get('cache-control');
      assert.equal(
        cache,
        ((reviews || moderation) && path.endsWith('/content')) ||
          ((path === '/profile/kids-pin' ||
            (notifications && (path.endsWith('/settings') || path === '/release-notifications')) ||
            ((reviews || moderation) && path.startsWith('/profile/reviews/'))) &&
            method === 'GET' &&
            (status === 200 ||
              (notifications && path === '/release-notifications' && status === 400) ||
              ((reviews || moderation) && status !== 401)))
          ? 'private, no-store'
          : 'no-store',
      );
      if (status < 400) {
        const key = method + ' ' + path;
        const expected = expectedLimit(method, path);
        assert.equal(Number(limit), expected, key);
        if (expected) {
          const reset = Number(h.get('x-ratelimit-reset'));
          assert(
            reset > 0 &&
              reset <= (expected === 10 && !notifications && !accounts && !comments ? 600 : 60),
          );
          if (
            expected === 10 &&
            !notifications &&
            !accounts &&
            !comments &&
            (!reviews || method === 'POST')
          )
            assert(reset > 540);
        }
      }
      const retry = Number(h.get('retry-after'));
      record = {
        device,
        method,
        path: path.replace(/users\/[^/]+/, 'users/:id'),
        status,
        cache,
        limit,
        changes,
      };
      if (moderation || profiles || reviews || comments || notifications)
        assert.equal(h.get('etag'), null);
      if (community || profiles) {
        record.location = h.get('content-location');
        record.secFetchSite = headers.get('sec-fetch-site');
      }
      if (library || community) {
        record.query = new URL(url).search;
        record.csrf = headers.get('x-yanemedia-csrf');
        if (init.body) record.request = JSON.parse(init.body);
      }
      if (!options.redirect) assert.deepEqual(changes, status === 200 ? (cookies[path] ?? []) : []);
      if (status === 429) {
        const longWindow =
          (reviews && method === 'POST') ||
          (method === 'PATCH' && ['/profile', '/profile/settings'].includes(path));
        assert(retry > 0 && retry <= (longWindow ? 600 : 60));
        if (longWindow) assert(retry > 540);
        if (roomChat) assert.equal(retry, options.retry);
        record.retryAfter = roomChat ? retry : true;
      }
      if (options.redirect) {
        assert.equal(h.get('referrer-policy'), 'no-referrer');
        assert.equal(h.get('location'), origin + options.redirect);
        record.location = options.redirect;
      } else if (status !== 204) {
        const json = await response.clone().json();
        assert(
          !/"password"|token_hash|yanemedia_session|yanemedia_telegram|\$argon2/i.test(
            JSON.stringify(json),
          ),
        );
        record.body = JSON.parse(
          JSON.stringify(json, (k, v) => {
            if (k === 'createdAt' || k === 'joinedAt') {
              assert(Number.isFinite(Date.parse(v)));
              return 'date';
            }
            return k === 'accountKey' ? 'telegram' : v;
          }),
        );
        if (status >= 400) assert(json.error?.code && json.error.message);
        else assert('data' in json);
      }
      return response;
    };
    let result;
    try {
      result = await action();
      assert(status < 400);
    } catch (error) {
      if (!record || status < 400 || error.name !== 'ApiClientError') throw error;
      assert.equal(error.status, status);
      assert.equal(error.code, record.body.error.code);
      assert.equal(error.code, options.code ?? errors[status]);
      assert.deepEqual(error.fields, record.body.error.details?.fields ?? []);
      if (status === 429) assert(error.retryAfterMs > 0);
      if (options.retry) assert.equal(error.retryAfterMs, options.retry * 1000);
    }
    if (reviewBefore) assert.deepEqual(await reviewState(), reviewBefore);
    if (before) {
      if (options.expiredUser) {
        const sessions = before[0].sessions;
        before[0].sessions = sessions.filter((s) => s.user_id !== options.expiredUser);
        assert.equal(before[0].sessions.length, sessions.length - 1);
      }
      assert.deepEqual(await raw(), before);
      assert.equal(messages.filter((x) => x.to || x.hash).length, count);
    }
    if (!library) record.db = await state();
    if (!options.difference) trace.push(record);
    return result;
  }
  if (life)
    return life.run({
      db,
      call,
      devices,
      session,
      trace,
      base: pilot ? proxy : base,
      origin,
      roomSync,
      roomChat,
      roomVoice,
    });
  if (rooms) return require('./rooms.cjs')({ db, call, devices, session, trace, base, origin });
  if (moderation)
    return (accounts ? require('./accounts.cjs') : require('./moderation.cjs'))({
      child,
      db,
      call,
      devices,
      session,
      trace,
      pilot,
      http,
      base,
      proxy,
      origin,
    });
  if (comments)
    return require('./comments.cjs')({ db, call, devices, session, trace, pilot, messages });
  if (reviews)
    return require('./reviews.cjs')({
      db,
      call,
      devices,
      session,
      trace,
      pilot,
      http,
      base: pilot ? proxy : base,
    });
  if (notifications)
    return notifications.run({
      restart,
      http,
      db,
      call,
      devices,
      session,
      trace,
      origin,
      base: pilot ? proxy : base,
    });
  if (friends)
    return require('./friends.cjs')({
      heartbeat: () => (pilot ? children[1].kill('SIGUSR1') : child.send('heartbeat')),
      db,
      call,
      devices,
      session,
      trace,
      http,
      base,
      proxy,
      origin,
      pilot,
      messages,
    });
  if (profiles)
    return require('./profiles.cjs')({
      db,
      call,
      devices,
      session,
      trace,
      http,
      base: pilot ? proxy : base,
      cursorSecret,
    });
  if (community)
    return require('./community.cjs')({
      db,
      call,
      devices,
      session,
      trace,
      base,
      origin,
      messages,
    });
  if (library)
    return require('./library.cjs')({ db, call, devices, session, trace, pilot, cursorSecret });
  if (switching)
    return require('./auth-switch.cjs')({
      mode,
      rows,
      call,
      devices,
      session,
      cookie,
      children,
      key,
      proxy,
      origin,
      http,
    });
  await require('./access-history.cjs')({
    changeAddress,
    sessions,
    pilot,
    http,
    rows,
    child,
    messages,
    devices,
    cookie,
    call,
    trace,
    base,
    liveBase: pilot ? proxy : base,
    origin,
    session,
    flow,
  });
  await dispatcher?.close();
  for (const [prefix, n] of [
    ['/auth', 13],
    ['/profile', 9],
  ]) {
    const routes = trace
      .filter((r) => r.path.startsWith(prefix) && r.status < 400)
      .map((r) => r.method + ' ' + r.path);
    assert.equal(new Set(routes).size, n);
  }
  return trace;
}

function compare(first, second) {
  assert.equal(second.length, first.length);
  for (let i = 0; i < first.length; i++) {
    step = 'compare request ' + i;
    assert.deepEqual(second[i], first[i]);
  }
}

async function main() {
  await prepare();
  if (library) await connected('fixture', require('./catalog-fixture.cjs').seed);
  const mode = 'public';
  if (rooms || switching) {
    await run(mode, 1);
    return;
  }
  if (registration) {
    const first = await run(mode, 1);
    console.log(mode, 'Nest baseline passed');
    const second = await run(mode, 2);
    compare(first, second);
    compare(await run(mode, 1, false, false), await run(mode, 2, false, false));
    const unconfigured = await run(mode, 1, true);
    compare(unconfigured, await run(mode, 2, true));
    console.log(mode, 'registration, login, SMTP, limits and rollback passed');
    return;
  }
  const first = await run(mode, 1);
  const second = await run(mode, 2);
  if (browser) return;
  compare(first, second);
  if (notifications) {
    const disabled = await run(mode, 1, false, false);
    compare(disabled, await run(mode, 2, false, false));
    first.push(...disabled);
  }
  if (library || community || playback) {
    const output = JSON.stringify(first, null, 2);
    assert(!/token_hash|yanemedia_session|password_hash/.test(output));
    writeFileSync('/output/' + mode + '.json', output);
    console.log(
      mode,
      first.length,
      moderation
        ? accounts
          ? 'account checks per copy'
          : 'moderation checks per copy'
        : comments
          ? 'discussion checks per copy'
          : reviews
            ? 'review checks per copy'
            : friends
              ? notifications
                ? 'notification checks per copy'
                : life
                  ? roomAccess
                    ? roomVoice
                      ? 'room voice checks per copy'
                      : roomChat
                        ? 'room chat checks per copy'
                        : roomSync
                          ? 'room sync checks per copy'
                          : 'room access checks per copy'
                    : 'room lifecycle checks per copy'
                  : 'friend checks per copy'
              : avatars
                ? 'avatar checks per copy'
                : profiles
                  ? 'profile requests per copy'
                  : community
                    ? 'community requests per copy'
                    : playback
                      ? 'playback snapshots per copy'
                      : 'library requests per copy, 15 routes',
    );
    return;
  }
  const logout = second.find(
    (r) => r.path === '/auth/logout' && r.device === 'a' && r.status === 200,
  );
  for (const field of ['status', 'body', 'db', 'changes', 'signals']) {
    const changed = second.with(second.indexOf(logout), { ...logout, [field]: null });
    assert.throws(() => compare(first, changed), assert.AssertionError);
  }
  const output = JSON.stringify(first, null, 2);
  assert(!/[a-zA-Z0-9_-]{43,}|fixture-password|updated-password/.test(output));
  writeFileSync('/output/' + mode + '.json', output);
  console.log(mode, first.length, 'requests per copy, mutation detected');
}
main().catch((error) => {
  // Do not print payloads, SQL parameters, URLs or assertion diffs.
  console.error(
    step,
    error.name,
    error.code,
    error.stack
      ?.split('\n')
      .filter((line) => line.includes('/contracts/'))
      .slice(0, 4),
  );
  if (typeof error.actual === 'number' && typeof error.expected === 'number')
    console.error('actual', error.actual, 'expected', error.expected);
  process.exit(1);
});
