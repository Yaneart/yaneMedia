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
  execFileSync('db-migrate', ['migrations'], { stdio: 'inherit' });
  await connected('postgres', (db) => db.query('create database fixture template pilot'));
}

module.exports = { connected, prepare, url };
