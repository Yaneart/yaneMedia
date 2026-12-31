// Test process only. Keep the real entry points, bootstrap, modules and storage.
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
assert.equal(existsSync('.env'), false);
assert.equal(process.env.NODE_ENV, 'test');
if (process.env.TEST_DISCOVERY) {
  process.env.NODE_ENV = 'production';
  const original = global.fetch;
  global.fetch = (input, init) => {
    const u = new URL(input);
    if (u.hostname === '127.0.0.1') return original(input, init);
    return Promise.resolve(require('./external-fetch.cjs').answer(u));
  };
}
const registry = process.argv[3] === '--registry';
const catalog = process.argv[3] === '--catalog';
const external = catalog && process.env.EXTERNAL_FIXTURE === '1';
const access = process.argv[3] === '--access';
const database = catalog || access ? process.argv[4] : registry ? 'from_rust' : 'pilot';
if (catalog || access) assert.match(database, /^(public|test)_([12]|cache_nest|15173|18180)$/);
assert.equal(process.env.DATABASE_URL, 'postgresql://pilot:pilot@127.0.0.1:5432/' + database);
assert.equal(process.env.MEDIA_ASSETS_ROOT, '/fixture/media');
assert.equal(process.argv[2], 'public');

function disable(provider, method) {
  assert.equal(typeof provider.prototype[method], 'function');
  provider.prototype[method] = () => {};
}

const src = '../../src/';
if (process.env.YANEMEDIA_RELEASE_WARMUP !== '1')
  disable(require(src + 'media/releases/releases.service').ReleasesService, 'startWarmup');
if (process.argv[3] === '--switch') require('./switch-fixture.cjs');
else if (access) {
  require('./access-fixture.cjs');
  if (process.env.TEST_FRIENDS === '1') require('./friends-live.cjs');
} else disable(require(src + 'friends/friends.socket').FriendsSocket, 'onModuleInit');
disable(
  require(src + 'profile/profile-asset-cleanup.service').ProfileAssetCleanupService,
  'onModuleInit',
);
const notifications = src + 'release-notifications/';
const { NotificationDelivery } = require(notifications + 'notification-delivery');
if (access && process.env.TEST_NOTIFICATIONS) {
  const init = NotificationDelivery.prototype.onModuleInit;
  NotificationDelivery.prototype.onModuleInit = function () {
    if (!process.env.TEST_AXUM_SOCKET) init.call(this);
    else
      this.friends.notices.on(
        'room',
        (...args) =>
          void fetch('http://127.0.0.1:3302', { method: 'POST', body: JSON.stringify(args) }),
      );
    process.on('message', ({ room }) => {
      if (room) this.friends.notices.emit('room', ...room);
    });
  };
  const http = global.fetch;
  global.fetch = (url, init) =>
    http(
      new URL(url).hostname === 'api.telegram.org' ? 'http://127.0.0.1:3303/sendMessage' : url,
      init,
    );
  require('node:https').request = (options, callback) =>
    require('node:http').request(
      {
        hostname: '127.0.0.1',
        port: 3303,
        path: '/push' + options.path,
        method: options.method,
        headers: options.headers,
      },
      callback,
    );
} else if (access && process.env.TEST_COMMENTS === '1') {
  NotificationDelivery.prototype.onModuleInit = function () {
    const { notices } = this.comments;
    notices.on('reply', (user, reply) => process.send({ user, reply }));
    require('node:http')
      .createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { user, reply } = JSON.parse(body);
        notices.emit('reply', user, reply);
        res.end();
      })
      .listen(3302, '127.0.0.1');
  };
} else if (access && process.env.TEST_COMMUNITY === '1') {
  const init = NotificationDelivery.prototype.onModuleInit;
  NotificationDelivery.prototype.onModuleInit = function () {
    init.call(this);
    const show = this.live.showNotice.bind(this.live);
    this.live.showNotice = async (user, tag, notice) => {
      const received = await show(user, tag, notice);
      process.send({ user, tag, received });
      return received;
    };
    this.friends.notices.on('friend', (user, actor, kind) => process.send({ user, actor, kind }));
  };
} else disable(NotificationDelivery, 'onModuleInit');
disable(
  require(notifications + 'push-notifications.service').PushNotificationsService,
  'onApplicationBootstrap',
);
disable(
  require(notifications + 'release-notifications.scheduler').ReleaseNotificationsScheduler,
  'onApplicationBootstrap',
);
if (access && process.env.TEST_NOTIFICATIONS && !process.env.TEST_AXUM_SOCKET) {
  require(
    notifications + 'release-notifications.scheduler',
  ).ReleaseNotificationsScheduler.prototype.onApplicationBootstrap = function () {
    this.releases.json = async (url, init) => {
      const response = await fetch('http://127.0.0.1:3305' + new URL(url).pathname, init);
      if (!response.ok) throw Error('fixture');
      return response.json();
    };
    require('node:http')
      .createServer(async (req, res) => {
        if (req.method !== 'POST') return res.writeHead(405).end();
        try {
          if (req.url === '/scan') await this.scan();
          else await this.push.deliver();
          res.writeHead(204).end();
        } catch {
          res.writeHead(500).end();
        }
      })
      .listen(3302, '127.0.0.1');
  };
}
if (catalog && process.env.TEST_BOT) {
  const { answer } = require('./external-fetch.cjs');
  const http = global.fetch;
  global.fetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'api.telegram.org')
      return http('http://127.0.0.1:3303/' + parsed.pathname.split('/').pop(), init);
    return answer(parsed, init?.body && JSON.parse(init.body));
  };
  const { TelegramBotDelivery } = require(src + 'telegram-bot/telegram-bot-delivery');
  TelegramBotDelivery.prototype.onApplicationBootstrap = function () {
    require('node:http')
      .createServer(async (req, res) => {
        let now = '';
        for await (const part of req) now += part;
        await this.deliver(new Date(now));
        res.writeHead(204).end();
      })
      .listen(3304, '127.0.0.1');
  };
} else {
  disable(
    require(src + 'telegram-bot/telegram-bot-polling').TelegramBotPolling,
    'onApplicationBootstrap',
  );
  disable(
    require(src + 'telegram-bot/telegram-bot-delivery').TelegramBotDelivery,
    'onApplicationBootstrap',
  );
}
if (!access) disable(require(src + 'rooms/rooms.service').RoomsService, 'onModuleInit');
if (external) require('./external-fetch.cjs').install();
else if ((catalog && !process.env.TEST_BOT) || process.env.TEST_ROOMS) {
  Date.now = existsSync('/fixture/clock')
    ? () => Number(require('node:fs').readFileSync('/fixture/clock', 'utf8'))
    : () => Date.parse('2026-01-01T12:30:00Z');
}
if (catalog && !external && !process.env.TEST_BOT && process.env.SWITCH !== 'catalog') {
  const { Client } = require('pg');
  const { appendFileSync } = require('node:fs');
  const query = Client.prototype.query;
  Client.prototype.query = function (statement, ...args) {
    appendFileSync('/fixture/sql', JSON.stringify(statement.text ?? statement) + '\n');
    return query.call(this, statement, ...args);
  };
}
if (registry) module.exports = require(src + 'app.module').AppModule;
else require(src + 'main');
