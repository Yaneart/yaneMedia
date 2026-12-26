const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const { execFile, execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, existsSync } = require('node:fs');
const { networkInterfaces } = require('node:os');
const { Client } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { MediaRegistryService } = require('../../src/media/registry/media-registry.service');
const { canonicalizeUserMedia } = require('../../src/user-media/user-media-canonicalization');

const url = 'postgresql://pilot:pilot@127.0.0.1:5432/';
async function connected(name, run) {
  const client = new Client({ connectionString: url + name, statement_timeout: 5000 });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function prepare() {
  assert.ok(process.env.NODE_ENV === 'test' && process.env.DATABASE_URL === url + 'pilot');
  assert.ok(
    !existsSync('.env') &&
      Object.values(networkInterfaces())
        .flat()
        .every((addr) => addr.internal),
  );
  await connected('pilot', async (db) => {
    const { rows } =
      await db.query(`select current_database() as db, host(inet_server_addr()) as addr,
      inet_server_port() as port, current_user as role, to_regclass('media_works') as existing`);
    assert.deepEqual(rows, [
      { db: 'pilot', addr: '127.0.0.1', port: 5432, role: 'pilot', existing: null },
    ]);
  });
  execFileSync('npm', ['run', 'db:migrate'], { stdio: 'inherit' });
  await connected('postgres', (db) => db.query('create database fixture template pilot'));
  execFileSync(
    'npm',
    [
      'test',
      '--',
      '--runInBand',
      '--runTestsByPath',
      'test/media/registry/media-registry-postgres.integration.spec.ts',
      'test/media/registry/user-media-merge-postgres.integration.spec.ts',
      '--json',
      '--outputFile=/output/jest.json',
    ],
    {
      stdio: 'inherit',
      env: { ...process.env, MEDIA_REGISTRY_POSTGRES_TEST: '1' },
    },
  );
  const report = JSON.parse(readFileSync('/output/jest.json'));
  assert.equal(report.numPassedTestSuites, 2);
  assert.ok(report.numPassedTests > 0 && report.numPassedTests === report.numTotalTests);
  await connected('fixture', (db) => db.query(readFileSync(__dirname + '/registry.sql', 'utf8')));
  if (process.argv[2] === '--rust-registry') {
    for (const file of ['routes.sql', 'registration.sql'])
      await connected('fixture', (db) => db.query(readFileSync(__dirname + '/' + file, 'utf8')));
  }
  await connected('postgres', async (db) => {
    await db.query('create database baseline template fixture');
    await db.query('create database replay template fixture');
  });
}

const target = 'work_00000000-0000-4000-8000-000000000001';
const source = 'work_00000000-0000-4000-8000-000000000002';
const owner = '10000000-0000-4000-8000-000000000001';
const bridge = { type: 'anime', title: 'Bridge', ids: { aniList: 42, imdb: 'tt1234567' } };
const locators = [source, 'first', 'missing', 'IMDB:TT1234567', 'anilist:0042', source];
const steps = [
  ['resolve', 'missing'],
  ['resolveRoutes', locators],
  ['resolveOrCreate', { type: 'movie', title: 'First', year: 2025, ids: { tmdb: 101 } }],
  ['resolveOrCreate', { type: 'movie', title: 'Changed', ids: { tmdb: 101, wikidata: 'q7' } }],
  ['resolveOrCreate', bridge, 409],
  // tvdb conflicts only after the transfer and redirect inside the transaction.
  ['resolveOrMergeVerified', { ...bridge, ids: { ...bridge.ids, tvdb: 18 } }, 409],
  [
    'canonicalizeUserMedia',
    { userId: owner, mappings: [{ sourceMediaRef: source, canonicalMediaRef: target }] },
  ],
  ['resolveOrMergeVerified', bridge],
  ['resolveOrMergeVerified', bridge],
  ['resolve', 'second'],
  ['resolveRefs', locators],
  ['resolveRoutes', locators],
];

const tables = [
  'media_works',
  'media_work_aliases',
  'history_items',
  'favorites',
  'ratings',
  'continue_watching_items',
  'reviews',
  'release_notifications',
  'telegram_bot_deliveries',
  'push_deliveries',
  'media_comments',
  'comment_reply_notifications',
  'telegram_bot_mutes',
  'friendships',
];

// Let PostgreSQL serialize timestamps before pg can truncate them to JS milliseconds.
async function snapshot(client) {
  const state = {};
  for (const table of tables) {
    const { rows } = await client.query(
      `select row_to_json(t) as item from ${table} t order by row_to_json(t)::text collate "C"`,
    );
    state[table] = rows.map((row) => row.item);
  }
  return state;
}

async function clock(client) {
  return (
    await client.query('select (extract(epoch from clock_timestamp())*1000000)::bigint as us')
  ).rows[0].us;
}

async function invoke(registry, method, input, status, db) {
  let result;
  try {
    const value =
      method === 'canonicalizeUserMedia'
        ? await canonicalizeUserMedia(db, input.mappings, input.userId)
        : await registry[method](input);
    result = value instanceof Map ? [...value] : (value ?? null);
    assert.equal(status, undefined);
  } catch (error) {
    if (!status || error.getStatus?.() !== status) throw error;
    result = { status, message: error.message };
  }
  return result;
}

async function record(client, name, operations = steps, rust = false) {
  const db = drizzle(client);
  const registry = new MediaRegistryService({ db });
  const trace = [];
  let before = await snapshot(client);
  for (const [method, input, status] of operations) {
    const start = await clock(client);
    let result;
    try {
      result = rust ? await registerRust(input) : await invoke(registry, method, input, status, db);
    } catch (error) {
      if (status !== 500 || error.cause?.message !== 'fixture failure') throw error;
      result = { status, message: error.cause.message };
    }
    if (rust) assert.equal(result.status, status);
    const end = await clock(client);
    const after = await snapshot(client);
    if (status || ['resolve', 'resolveRoutes', 'resolveRefs'].includes(method))
      assert.deepEqual(after, before);
    trace.push({ method, input, start, end, result, before, after });
    before = after;
  }
  writeFileSync('/output/' + name + '.json', JSON.stringify(trace, null, 2));
  return trace;
}

function comparable(trace) {
  const [registration, extension] = trace.filter((step) => step.method === 'resolveOrCreate');
  const [merge, repeat] = trace.filter(
    (step) => step.method === 'resolveOrMergeVerified' && !step.result.status,
  );
  const created = registration.result.mediaRef;
  assert.match(created, /^work_[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.ok(!trace[0].before.media_works.some((w) => w.media_ref === created));
  assert.equal(extension.result.mediaRef, created);
  assert.equal(merge.result.mediaRef, target);
  assert.deepEqual(repeat.before, repeat.after);
  assert.equal(
    registration.after.media_works.find((w) => w.media_ref === created)?.slug,
    registration.result.slug,
  );
  assert.deepEqual(
    extension.after.media_work_aliases
      .filter((a) => a.media_ref === created)
      .map((a) => a.namespace + ':' + a.value)
      .sort(),
    ['tmdb:101', 'wikidata:Q7'],
  );
  assert.equal(
    merge.after.media_works.find((w) => w.media_ref === source)?.redirect_media_ref,
    target,
  );
  assert.equal(merge.after.reviews.filter((row) => row.deleted_at !== null).length, 2);
  return normalize(trace);
}

function normalize(trace) {
  const ids = new Map();
  const generated = new Map();
  return trace.map(({ method, input, start, end, result, before, after }, index) => {
    if (index) assert.deepEqual(before, trace[index - 1].after);
    const state = structuredClone(after);
    if (
      method === 'resolveOrCreate' &&
      !result.status &&
      !before.media_works.some((w) => w.media_ref === result.mediaRef)
    ) {
      assert.match(
        result.mediaRef,
        /^work_[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      );
      assert.equal(
        state.media_works.find((w) => w.media_ref === result.mediaRef)?.slug,
        result.slug,
      );
      ids.set(result.mediaRef, '$new-' + index);
    }
    function date(row, key, field, app = false) {
      const value = row[field];
      if (!generated.has(key)) {
        assert.match(value, /Z$|[+]00:00$/);
        const fraction = value.match(/[.](\d+)/)?.[1] ?? '';
        const us = BigInt(Date.parse(value)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3));
        assert.ok(
          us >= (app ? (BigInt(start) / 1000n) * 1000n : BigInt(start)) && us <= BigInt(end),
          key,
        );
        generated.set(key, { value, index });
      }
      assert.equal(value, generated.get(key).value);
      row[field] = 'step-' + generated.get(key).index;
    }
    for (const row of state.media_works) {
      if (ids.has(row.media_ref)) {
        date(row, row.media_ref + '-created', 'created_at');
        date(row, row.media_ref + '-updated', 'updated_at');
        const suffix = row.media_ref.slice(-8);
        if (row.slug.endsWith('-' + suffix)) {
          row.slug = row.slug.slice(0, -8) + '$suffix';
          if (result.mediaRef === row.media_ref) result = { ...result, slug: row.slug };
        }
      }
      if (row.media_ref === source && row.redirect_media_ref)
        date(row, 'redirect', 'updated_at', true);
    }
    for (const row of state.media_work_aliases) {
      if (ids.has(row.media_ref)) date(row, row.namespace + ':' + row.value, 'created_at');
    }
    for (const row of state.reviews) {
      if (row.deleted_at !== null) date(row, row.review_id, 'deleted_at');
    }
    // Only exact occurrences of the new ID can vary, including in returned identities.
    const normalized = JSON.parse(
      JSON.stringify({ method, input, result, state }, (_, v) => ids.get(v) ?? v),
    );
    for (const rows of Object.values(normalized.state))
      rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return normalized;
  });
}

async function main() {
  await prepare();
  if (process.argv[2] === '--rust-registry') {
    await compareReads();
    await connected('postgres', (client) =>
      client.query('alter database replay reset default_transaction_read_only'),
    );
    return compareRegistration();
  }
  const baseline = await connected('baseline', (client) => record(client, 'baseline'));
  await connected('replay', async (client) => {
    const replay = await record(client, 'replay');
    assert.deepEqual(replay[0].before, baseline[0].before);
    const expected = comparable(baseline);
    assert.deepEqual(comparable(replay), expected);
    const deleted = await client.query('delete from history_items where user_id=$1', [owner]);
    assert.equal(deleted.rowCount, 1);
    replay.at(-1).after = await snapshot(client);
    assert.notDeepEqual(comparable(replay), expected);
    console.log(
      `${steps.length} operations matched on two copies, ${tables.length} tables. Missing history row detected.`,
    );
  });
}
async function compareReads() {
  const keys = [
    ...locators,
    target,
    'old',
    'old-slug',
    'middle',
    'bare',
    '',
    ' second ',
    'Second',
    'tvdb:005',
    'tmdb:77',
    'TMDB: 00077 ',
    'WikiData:q7',
    'MYANIMELIST:09',
    'WorldART:8',
    'SHIKIMORI:\uFEFF12\u00a0',
    'aniList:42',
    'aniList:000042',
    'kinopoisk:' + '9'.repeat(128),
    'kinopoisk:0' + '9'.repeat(128),
    'tmdb:0',
    'tmdb:000',
    'tmdb:-77',
    'tmdb:+77',
    'tmdb:７７',
    'tmdb:77:1',
    'tmdb:\u008577',
    ' tmdb:77',
    'imdb:tt123456',
    'wikidata:Q07',
    'unknown:42',
  ];
  const hundred = ['old', ...Array.from({ length: 98 }, (_, i) => 'skip-' + i), 'second'];
  const batches = [[], keys, hundred, [...hundred, 'old'], [...hundred, 'old', 'first']];
  const errors = [
    ['loop-first', 409],
    ['gone', 404],
  ];
  const cases = [
    ...keys.map((key) => ['resolve', key]),
    ...errors.map(([key, status]) => ['resolve', key, status]),
  ];
  for (const method of ['resolveRoutes', 'resolveRefs']) {
    for (const batch of batches) cases.push([method, batch]);
    for (const [key, status] of errors) {
      cases.push([method, ['old', 'missing', key], status], [method, [...hundred, key], status]);
    }
  }
  const before = await connected('baseline', async (client) => {
    const registry = new MediaRegistryService({ db: drizzle(client) });
    const initial = await snapshot(client);
    const trace = [];
    for (const [method, input, status] of cases) {
      const result = await invoke(registry, method, input, status);
      trace.push({ method, input, result });
    }
    assert.deepEqual(await snapshot(client), initial);
    writeFileSync('/output/routes.json', JSON.stringify(trace, null, 2));
    return initial;
  });
  await connected('replay', async (client) => {
    assert.deepEqual(await snapshot(client), before);
    await client.query('alter database replay set default_transaction_read_only = on');
    const report = execFileSync('/probe', ['--ignored', '--exact', 'registry::tests::reads'], {
      encoding: 'utf8',
      timeout: 30000,
    });
    console.log(report);
    assert.match(report, /test result: ok\. 1 passed;/);
    assert.deepEqual(await snapshot(client), before);
    console.log(cases.length + ' registry reads matched, ' + tables.length + ' tables unchanged.');
  });
}

async function registerRust(input) {
  const { stdout } = await promisify(execFile)(
    '/probe',
    ['--ignored', '--exact', 'registry::tests::register', '--nocapture'],
    { timeout: 10000, env: { ...process.env, REGISTRATION: JSON.stringify(input) } },
  );
  assert.match(stdout, /test result: ok\. 1 passed;/);
  return JSON.parse(stdout.match(/^result=(.+)$/m)[1]);
}

async function compareRegistration() {
  const movie = { type: 'movie', title: 'Лёд и йод', originalTitle: '東京', year: 2026 };
  const create = (tmdb, overrides = {}) => ({ ...movie, ids: { tmdb }, ...overrides });
  const extension = create(101, {
    title: 'Changed',
    ids: { tmdb: '00101', imdb: ' TT7654321 ', wikidata: 'q9', worldArt: 10 },
  });
  const cases = [
    [create(101)],
    [extension],
    [extension],
    [create(102)],
    [create(103)],
    [create(104)],
    [create(105, { originalTitle: 'Léon: １２３' })],
    [create(106, { title: 'a'.repeat(239) + ' Щ' })],
    [create(107, { title: '東京' })],
    [create(101, { type: 'series' }), 409],
    [create(101, { ids: { tmdb: 101, imdb: 'tt7654322', tvdb: 33 } }), 409],
    [bridge, 409],
    [
      create(0, {
        ids: { tmdb: 0, aniList: 1.5, worldArt: 2 ** 53, imdb: true, TVDB: 1, kinopoisk: null },
      }),
      404,
    ],
    [create(108, { title: 'Full' }), 409],
    [create(999), 500],
  ];
  const operations = cases.map(([input, status]) => ['resolveOrCreate', input, status]);
  const baseline = await connected('baseline', (client) =>
    record(client, 'nest-registration', operations),
  );
  assert.equal(baseline[1].result.slug, baseline[0].result.slug);
  assert.deepEqual(baseline[2].before, baseline[2].after);
  await connected('replay', async (client) => {
    const replay = await record(client, 'rust-registration', operations, true);
    assert.deepEqual(replay[0].before, baseline[0].before);
    assert.deepEqual(normalize(replay), normalize(baseline));
    console.log(
      cases.length +
        ' registrations matched, including rollback across ' +
        tables.length +
        ' tables.',
    );
    await checkLocks(client, extension, create(201));
  });
}

async function checkLocks(client, extension, fresh) {
  async function waiting(mode, subid, count) {
    const deadline = Date.now() + 3000;
    do {
      const { rowCount } = await client.query(
        `select from pg_locks where locktype='advisory'
         and not granted and mode=$1 and objsubid=$2 and pg_backend_pid()=any(pg_blocking_pids(pid))`,
        [mode, subid],
      );
      if (rowCount === count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    } while (Date.now() < deadline);
    assert.fail('missing wait for ' + mode);
  }
  for (const [input, mode, status] of [
    [extension, 'ShareLock', undefined],
    [bridge, 'ExclusiveLock', 409],
  ]) {
    await client.query('begin; select pg_advisory_xact_lock(725134,7)');
    const pending = registerRust(input);
    await waiting(mode, 2, 1);
    await client.query('commit');
    assert.equal((await pending).status, status);
  }
  // Simulate a concurrent move through other aliases while registration waits.
  await client.query('begin; select pg_advisory_xact_lock(725134,7)');
  const moved = registerRust(bridge);
  await waiting('ExclusiveLock', 2, 1);
  await client.query('update media_work_aliases set media_ref=$1 where media_ref=$2', [
    target,
    source,
  ]);
  await client.query('commit');
  assert.equal((await moved).mediaRef, target);
  const before = await snapshot(client);
  // Both callers queue on the same alias. The winner must skip the global lock.
  await client.query('select pg_advisory_lock(725134,7)');
  await client.query("begin; select pg_advisory_xact_lock(hashtext('tmdb:201'))");
  const callers = [registerRust(fresh), registerRust(fresh)];
  await waiting('ExclusiveLock', 1, 2);
  await client.query('commit');
  await waiting('ShareLock', 2, 1);
  await client.query('select pg_advisory_unlock(725134,7)');
  const [first, second] = await Promise.all(callers);
  assert.ok(first.mediaRef);
  assert.deepEqual(first, second);
  const after = await snapshot(client);
  assert.equal(after.media_works.length, before.media_works.length + 1);
  assert.equal(after.media_work_aliases.length, before.media_work_aliases.length + 1);
  console.log('Alias contention, zero/shared/exclusive modes and concurrent registration passed.');
}

main();
