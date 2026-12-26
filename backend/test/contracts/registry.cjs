const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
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
    await connected('fixture', (db) => db.query(readFileSync(__dirname + '/routes.sql', 'utf8')));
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

async function record(client, name) {
  const db = drizzle(client);
  const registry = new MediaRegistryService({ db });
  const trace = [];
  let before = await snapshot(client);
  for (const [method, input, status] of steps) {
    const start = await clock(client);
    const result = await invoke(registry, method, input, status, db);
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
  const generated = new Map();
  return trace.map(({ method, input, start, end, result, before, after }, index) => {
    if (index) assert.deepEqual(before, trace[index - 1].after);
    const state = structuredClone(after);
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
      if (row.media_ref === created) {
        date(row, 'created', 'created_at');
        date(row, 'updated', 'updated_at');
      }
      if (row.media_ref === source && row.redirect_media_ref)
        date(row, 'redirect', 'updated_at', true);
    }
    for (const row of state.media_work_aliases) {
      if (row.media_ref === created) date(row, row.namespace + ':' + row.value, 'created_at');
    }
    for (const row of state.reviews) {
      if (row.deleted_at !== null) date(row, row.review_id, 'deleted_at');
    }
    // Only exact occurrences of the new ID can vary, including in returned identities.
    const normalized = JSON.parse(
      JSON.stringify({ method, input, result, state }, (_, v) => (v === created ? '$new' : v)),
    );
    for (const rows of Object.values(normalized.state))
      rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return normalized;
  });
}

async function main() {
  await prepare();
  if (process.argv[2] === '--rust-registry') return compareReads();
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

main();
