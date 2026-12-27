const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { networkInterfaces } = require('node:os');
const { Client } = require('pg');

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
}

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

module.exports = { connected, prepare, url, snapshot, tables };
