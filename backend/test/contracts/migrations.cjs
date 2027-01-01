const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const { connected, prepare, url } = require('./postgres.cjs');

const journal = require('../../drizzle/meta/_journal.json');
const total = journal.entries.length;
const old = 44;
const sql = (name, query) => connected(name, async (db) => (await db.query(query)).rows);
const history = (name) =>
  sql(name, 'select created_at, hash from drizzle.__drizzle_migrations order by id');
async function run(name, role = 'migrator', directory = 'drizzle') {
  const { stdout } = await promisify(execFile)('/db-migrate', [directory], {
    env: {
      DATABASE_URL: (role === 'pilot' ? url : url.replace('pilot:pilot', role + ':test')) + name,
    },
    timeout: 15000,
  });
  return stdout.trim();
}

async function main() {
  // Includes the loopback guard and a full reference database from drizzle-kit.
  await prepare();
  for (const { tag } of journal.entries) {
    assert.ok(!fs.readFileSync('drizzle/' + tag + '.sql').includes(13), tag + ' must use LF');
  }
  const expected = await history('pilot');
  assert.equal(expected.length, total);
  assert.equal(await run('fixture', 'pilot'), 'Applied 0 migrations');
  await sql('postgres', "create role migrator login password 'test'");
  await sql('postgres', "create role reader login password 'test'");
  await sql('postgres', 'create database fresh owner migrator');
  await assert.rejects(run('fresh', 'reader'), /permission denied/);
  assert.deepEqual(await sql('fresh', "select to_regnamespace('drizzle') as schema"), [
    { schema: null },
  ]);

  // Hold both processes at the same lock before either can bootstrap the journal.
  await connected('fresh', async (db) => {
    await db.query('select pg_advisory_lock(725134,10)');
    const results = Promise.allSettled([run('fresh'), run('fresh')]);
    let waiting = 0;
    for (let i = 0; i < 100 && waiting < 2; i++) {
      await delay(30);
      waiting = (
        await db.query("select pid from pg_locks where locktype='advisory' and not granted")
      ).rowCount;
    }
    await db.query('select pg_advisory_unlock(725134,10)');
    const outputs = (await results).map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    assert.equal(waiting, 2);
    assert.deepEqual(outputs.sort(), ['Applied 0 migrations', 'Applied ' + total + ' migrations']);
  });
  assert.deepEqual(await history('fresh'), expected);
  assert.equal(await run('fresh'), 'Applied 0 migrations');
  await sql('fresh', "update drizzle.__drizzle_migrations set hash='wrong' where id=2");
  await assert.rejects(run('fresh'), /history mismatch at 1/);

  const folder = '/fixture/old';
  fs.cpSync('drizzle', folder, { recursive: true });
  for (const { tag } of journal.entries.slice(old)) fs.unlinkSync(folder + '/' + tag + '.sql');
  fs.writeFileSync(
    folder + '/meta/_journal.json',
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, old) }),
  );
  await assert.rejects(run('fixture', 'pilot', folder), /history mismatch at 44/);
  await sql('postgres', 'create database legacy owner migrator');
  await connected('legacy', async (db) => {
    await db.query('set role migrator');
    await migrate(drizzle(db), { migrationsFolder: folder });
    await db.query("insert into users(display_name,handle) values ('Before','before')");
  });
  await sql('postgres', 'create database upgrade owner migrator template legacy');
  await sql('upgrade', 'alter table users add column muted_notifications text[]');
  await assert.rejects(run('upgrade'), /already exists/);
  assert.deepEqual(await history('upgrade'), expected.slice(0, old));
  assert.deepEqual(
    await sql('upgrade', "select to_regclass('history_items_media_ref_index') as idx"),
    [{ idx: null }],
  );
  await sql('upgrade', 'alter table users drop column muted_notifications');
  assert.equal(await run('upgrade'), 'Applied ' + (total - old) + ' migrations');
  assert.deepEqual(await history('upgrade'), expected);
  assert.equal(await run('upgrade'), 'Applied 0 migrations');
  await connected('upgrade', async (db) => {
    await db.query('set role migrator');
    await migrate(drizzle(db), { migrationsFolder: 'drizzle' });
  });
  assert.deepEqual(await history('upgrade'), expected);
  assert.deepEqual(await sql('upgrade', 'select display_name, muted_notifications from users'), [
    { display_name: 'Before', muted_notifications: [] },
  ]);
  assert.deepEqual(await history('legacy'), expected.slice(0, old));
  console.log(
    'OK: Drizzle, permissions, concurrent bootstrap, repeat, drift, rollback and upgrade',
    old,
    total,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
