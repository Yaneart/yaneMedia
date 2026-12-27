const assert = require('node:assert/strict');
const fs = require('node:fs');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  EditorialCatalogRepository,
} = require('../../src/media/catalog/editorial-catalog.repository');
const { prepare, connected } = require('./postgres.cjs');
const { registry } = require('./catalog.cjs');
const { seed, root } = require('./catalog-fixture.cjs');

const [action, name] = process.argv.slice(2);
assert.match(name, /^(home|public)_(15173|18180)$/);
const clock = (minute) =>
  fs.writeFileSync('/fixture/clock', String(Date.UTC(2026, 0, 1, 12, minute)));

async function main() {
  if (action === 'seed') {
    if (name === 'home_15173') {
      await prepare();
      await connected('postgres', (db) => db.query('create extension pg_stat_statements'));
    }
    await connected('postgres', (db) => db.query('create database ' + name + ' template fixture'));
    await connected(name, (db) => seed(db, true));
    fs.cpSync(root, '/fixture/media', { recursive: true });
    clock(30);
    return;
  }
  await connected(name, async (db) => {
    if (action === 'publish') {
      const {
        rows: [{ id }],
      } = await db.query("select id from catalog_revisions where status='staging'");
      await new EditorialCatalogRepository({ db: drizzle(db) }).publishRevision(id);
      clock(32);
    } else {
      const state = await registry(db);
      assert.equal(
        state.works.find((w) => w.slug === 'legacy').redirect_media_ref,
        state.works.find((w) => w.slug === 'north').media_ref,
      );
      console.log(JSON.stringify(state));
    }
  });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
