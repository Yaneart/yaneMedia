import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const dir = process.argv[2];

const switching = process.argv[3] === '--library-switch';
const browser = await chromium.launch();
const work = (n) => 'work_00000000-0000-4000-8000-00000000000' + n;
const origin = 'http://localhost:5173';
const a = 'a@example.org',
  b = 'b@example.org';
async function check(name) {
  const script = readFileSync(dir + '/' + name.split('_')[0] + '.js');
  const socketPath = dir + '/' + name + '.sock';
  for (let i = 0; !existsSync(socketPath); i++) {
    assert(i < 400, name);
    await wait(100);
  }
  function send(path, method = 'GET', headers = {}, data) {
    return new Promise((resolve, reject) => {
      request({ socketPath, path, method, headers, agent: false }, async (res) => {
        let body = '';
        res.setEncoding('utf8');
        for await (const chunk of res) body += chunk;
        const headers = { ...res.headers };
        if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'][0];
        resolve({ status: res.statusCode, body, headers });
      })
        .on('error', reject)
        .end(data);
    });
  }
  const state = async () => JSON.parse((await send('/state')).body);
  const initial = [['owner_a', 'progress', '2', 77]];
  assert.deepEqual(await state(), initial);
  let owner = 'nest';
  let fault = switching ? null : 'deny';
  let held = 0;
  let dropped = 0;
  let denied = 0;
  const barrier = Promise.withResolvers();
  async function device(ref, context) {
    const page = await (context ?? (await browser.newContext())).newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => console.error(e));
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<body><script type="module" src="/web.js"></script>',
        });
      if (url.pathname === '/web.js')
        return route.fulfill({ contentType: 'application/javascript', body: script });
      const path = url.pathname.slice('/api/v1'.length);
      const headers = await req.allHeaders();
      const write = req.method() !== 'GET' && !path.startsWith('/auth/');
      const action = (ref || switching) && write ? fault : null;
      if (switching && action) assert.equal(req.method() + ' ' + path, 'POST /favorites');
      if (action === 'deny') delete headers['x-yanemedia-csrf'];
      const res = await send(path, req.method(), headers, req.postDataBuffer());
      if (switching) {
        assert.equal(
          res.headers['x-pilot-owner'],
          path.startsWith('/auth/') ? 'nest' : owner,
          path,
        );
        assert.equal(res.headers['cache-control'], 'no-store');
      }
      assert.equal(res.status, action === 'deny' ? 403 : 200, path + ' ' + res.body.slice(0, 100));
      if (name.endsWith('2') && !path.startsWith('/auth/'))
        assert.equal(res.headers['x-pilot-owner'], 'axum');
      if (action === 'deny') denied++;
      if (action === 'hold') {
        held++;
        await barrier.promise;
      }
      if (action === 'drop') {
        dropped++;
        return route.abort();
      }
      await route.fulfill(res);
    });
    if (ref)
      await page.addInitScript(
        ([queued, mediaRef, duplicate, local]) => {
          if (sessionStorage.seed) return;
          sessionStorage.seed = '1';
          const store = (key, value) =>
            localStorage.setItem('yanemedia-' + key, JSON.stringify({ version: 2, ...value }));
          const date = new Date().toISOString();
          store('favorites', { mediaRefs: [mediaRef] });
          store('opening-history', {
            entries: [mediaRef, duplicate].map((mediaRef) => ({ mediaRef, openedAt: date })),
          });
          store('continue-watching', {
            entries: [queued, mediaRef, duplicate, local].map((mediaRef) => ({
              mediaRef,
              mediaSnapshot: { title: 'Movie' },
              episode: null,
              sourceRef: mediaRef === local ? 'local-torrent' : 'direct',
              positionSeconds: 12,
              durationSeconds: 100,
              updatedAt: date,
            })),
          });
        },
        [work(4), work(ref), work(2), work(5)],
      );
    await page.goto(origin);
    await page.waitForFunction(() => window.library?.owner === 'guest');
    return page;
  }
  async function login(page, email) {
    await page.evaluate((email) => window.library.login(email), email);
    await page.waitForFunction(
      (email) => window.library.owner === email && window.library.ready,
      email,
    );
  }
  if (switching) {
    await runSwitch({
      send,
      state,
      device,
      login,
      setOwner: (next) => (owner = next),
      setFault: (next) => (fault = next),
    });
    assert.equal(denied, 1);
    assert.equal(dropped, 1);
    await send('/done');
    return;
  }
  const failed = (page) => page.waitForFunction(() => window.library.errors.every(Boolean));
  const page = await device(1);
  await login(page, a);
  await failed(page);
  assert.deepEqual(await state(), initial);
  fault = 'drop';
  await page.evaluate(() => window.library.retry());
  for (let i = 0; dropped < 3; i++) {
    assert(i < 100);
    await wait(50);
  }
  await failed(page);
  const partial = [
    ['owner_a', 'favorites', '1', 0],
    ['owner_a', 'history', '2', 0],
    ['owner_a', 'progress', '1', 12],
    ...initial,
  ];
  assert.deepEqual(await state(), partial);
  const other = await device();
  // Simulate quota exhaustion between reading guest data and claiming it.
  await other.evaluate(
    (ref) =>
      localStorage.setItem('yanemedia-favorites', JSON.stringify({ version: 2, mediaRefs: [ref] })),
    work(5),
  );
  await other.reload();
  await other.waitForFunction(
    () => window.library?.owner === 'guest' && window.library.favorites.length === 1,
  );
  await other.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    };
  });
  await login(other, a);
  assert.deepEqual(
    await other.evaluate(() => JSON.parse(localStorage['yanemedia-favorites']).mediaRefs),
    [work(5)],
  );
  assert.deepEqual(await other.evaluate(() => window.library.favorites), [work(1)]);
  assert.deepEqual(await other.evaluate(() => window.library.progress), [
    [work(1), 12],
    [work(2), 77],
  ]);
  for (const [ref, positionSeconds] of [
    [work(1), 55],
    [work(4), 66],
  ])
    await other.evaluate(
      ([ref, positionSeconds]) =>
        window.library.saveAccountContinueWatching(ref, {
          sourceRef: 'direct',
          episode: null,
          positionSeconds,
          durationSeconds: 100,
        }),
      [ref, positionSeconds],
    );
  assert.deepEqual(await state(), [
    partial[0],
    partial[1],
    ['owner_a', 'progress', '1', 55],
    ...initial,
    ['owner_a', 'progress', '4', 66],
  ]);
  fault = null;
  await page.evaluate(() => window.library.retry());
  await page.waitForFunction(
    () =>
      !Object.keys(localStorage).some((k) => k.includes(':pending:')) &&
      JSON.parse(localStorage['yanemedia-continue-watching']).entries.length === 1,
  );
  await page.waitForLoadState('networkidle');
  const final = [
    partial[0],
    ['owner_a', 'history', '1', 0],
    partial[1],
    ['owner_a', 'progress', '1', 55],
    ...initial,
    ['owner_a', 'progress', '4', 66],
  ];
  assert.deepEqual(await state(), final);
  assert.deepEqual(await page.evaluate(() => window.library.progress), [
    [work(4), 66],
    [work(1), 55],
    [work(2), 77],
  ]);
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(localStorage['yanemedia-continue-watching']).entries.map((e) => [
        e.mediaRef,
        e.sourceRef,
        e.positionSeconds,
      ]),
    ),
    [[work(5), 'local-torrent', 12]],
  );
  const switcher = await device(3);
  const stale = await device(null, switcher.context());
  assert.deepEqual(await stale.evaluate(() => window.library.favorites), [work(3)]);
  fault = 'hold';
  await login(switcher, a);
  for (let i = 0; held < 3; i++) {
    assert(i < 100);
    await wait(50);
  }
  await switcher.evaluate(() => window.library.logout());
  await switcher.waitForFunction(() => window.library.owner === 'guest');
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], [[work(5), 12]]],
  );
  fault = null;
  await login(switcher, b);
  await stale.evaluate(() => window.library.refresh());
  await stale.waitForFunction(
    () => window.library.owner === 'b@example.org' && window.library.ready,
  );
  assert.deepEqual(
    await stale.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  barrier.resolve();
  await switcher.waitForLoadState('networkidle');
  const snapshot = await state();
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  assert.deepEqual(
    snapshot.filter((row) => row[0] === 'owner_b'),
    [],
  );
  assert.deepEqual(
    snapshot.filter((row) => row[2] !== '3'),
    final,
  );
  await switcher.reload();
  await switcher.waitForFunction(
    () => window.library?.owner === 'b@example.org' && window.library.ready,
  );
  assert.deepEqual(
    await switcher.evaluate(() => [
      window.library.history,
      window.library.favorites,
      window.library.progress,
    ]),
    [[], [], []],
  );
  await switcher.evaluate(() => window.library.logout());
  await login(switcher, a);
  await switcher.waitForFunction(
    () => !Object.keys(localStorage).some((k) => k.includes(':pending:')),
  );
  assert.deepEqual(await state(), [
    final[0],
    ['owner_a', 'favorites', '3', 0],
    final[1],
    final[2],
    ['owner_a', 'history', '3', 0],
    final[3],
    final[4],
    ['owner_a', 'progress', '3', 12],
    final[5],
  ]);
  console.log(name, 'denial, lost response, two devices, switch and recovery passed');
  await send('/done');
  for (const p of [page, other, switcher]) await p.context().close();
}
try {
  for (const mode of ['home', 'public'])
    for (const copy of switching ? [1] : [1, 2]) await check(mode + '_' + copy);
} finally {
  await browser.close();
}

async function runSwitch({ send, state, device, login, setOwner, setFault }) {
  await send('/baseline');
  const page = await device(),
    other = await device();
  await login(page, a);
  await login(other, b);
  const cookies = async (p) =>
    (await p.context().cookies()).map((c) => c.name + '=' + c.value).join('; ');
  const cookie = await cookies(page);
  assert(cookie);
  async function write(n) {
    await page.evaluate(
      async ([ref, n]) => {
        const api = window.library;
        await api.recordAccountOpening(ref);
        await api.addAccountFavorites([ref]);
        await api.saveAccountContinueWatching(ref, {
          sourceRef: 'direct',
          episode: null,
          positionSeconds: n * 10,
          durationSeconds: 100,
        });
        await api.upsertRating(ref, n);
      },
      [work(n), n],
    );
  }
  async function read(nums) {
    for (const [p, email, expected] of [
      [page, a, nums],
      [other, b, []],
    ]) {
      await p.reload();
      await p.waitForFunction(
        (email) => window.library.owner === email && window.library.ready,
        email,
      );
      const data = await p.evaluate(async (refs) => {
        const { history, favorites, progress, getOwnRating } = window.library;
        return {
          history,
          favorites,
          progress,
          ratings: await Promise.all(
            refs.map(async (ref) => (await getOwnRating(ref))?.value ?? null),
          ),
        };
      }, nums.map(work));
      assert.deepEqual(data, {
        history: expected.map(work),
        favorites: expected.map(work),
        progress: expected.map((n) => [work(n), n * 10]),
        ratings: nums.map((n) => (expected.includes(n) ? n : null)),
      });
    }
    assert((await cookies(page)) === cookie);
    assert.deepEqual(
      await state(),
      ['favorites', 'history', 'progress', 'rating'].flatMap((kind) =>
        nums
          .toReversed()
          .map((n) => [
            'owner_a',
            kind,
            String(n),
            kind === 'progress' ? n * 10 : kind === 'rating' ? n : 0,
          ]),
      ),
    );
  }
  async function rate(expectedOwner, token = cookie) {
    const status = expectedOwner === 'gate' ? 429 : 200;
    const res = await send(
      '/media/' + work(2) + '/rating',
      'PUT',
      { cookie: token, origin, 'content-type': 'application/json', 'x-yanemedia-csrf': '1' },
      JSON.stringify({ value: status === 429 ? 9 : token === cookie ? 2 : 7 }),
    );
    assert.equal(res.status, status);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-pilot-owner'], expectedOwner);
    if (status === 429) assert(Number(res.headers['retry-after']) > 0);
  }
  const measure = () => send('/measure', 'GET', { cookie });
  await write(2);
  await read([2]);
  await measure();
  // One PUT in write() plus 14 more in each phase share the same window.
  for (let i = 0; i < 14; i++) await rate('nest');
  await send('/pilot');
  setOwner('axum');
  await read([2]);
  await measure();
  const before = await state();
  setFault('deny');
  await assert.rejects(page.evaluate((ref) => window.library.addAccountFavorites([ref]), work(3)));
  assert.deepEqual(await state(), before);
  setFault('drop');
  await assert.rejects(page.evaluate((ref) => window.library.addAccountFavorites([ref]), work(3)));
  assert((await state()).some(([, kind, n]) => kind === 'favorites' && n === '3'));
  setFault(null);
  await write(3);
  await read([3, 2]);
  for (let i = 0; i < 14; i++) await rate('axum');
  await rate('gate');
  await measure();
  await send('/rollback');
  setOwner('nest');
  await read([3, 2]);
  await measure();
  await rate('gate');
  await read([3, 2]);
  await rate('nest', await cookies(other));
  assert.equal(
    await page.evaluate(async (ref) => (await window.library.getOwnRating(ref)).value, work(2)),
    2,
  );
  assert.equal(
    await other.evaluate(async (ref) => (await window.library.getOwnRating(ref)).value, work(2)),
    7,
  );
  assert(
    (await state()).some(
      ([user, kind, n, value]) =>
        user === 'owner_b' && kind === 'rating' && n === '2' && value === 7,
    ),
  );
  await page.evaluate((ref) => window.library.addAccountFavorites([ref]), work(4));
  assert(
    (await state()).some(
      ([user, kind, n]) => user === 'owner_a' && kind === 'favorites' && n === '4',
    ),
  );
  await page.context().close();
  await other.context().close();
  console.log('Library switch and rollback passed');
}
