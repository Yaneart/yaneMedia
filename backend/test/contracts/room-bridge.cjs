const assert = require('node:assert/strict');
const { createServer, connect } = require('node:net');
const { existsSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');
const { hashPassword } = require('../../src/auth/password');

async function seed(db) {
  const hash = await hashPassword('fixture-password');
  const { rows } = await db.query(
    `insert into users(handle,display_name,email_verified_at,email,password_hash)
    values ('owner_a','Owner A',now(),'a@example.org',$1),('owner_b','Owner B',now(),'b@example.org',$1) returning id,handle`,
    [hash],
  );
  const ids = rows.sort((a, b) => a.handle.localeCompare(b.handle)).map((row) => row.id);
  await db.query(
    'insert into friendships(requester_id,recipient_id,accepted_at) values($1,$2,now())',
    ids,
  );
  return ids;
}

module.exports = async (db, name, target, existing) => {
  const ids = existing ?? (await seed(db));
  // Forward raw HTTP, including WebSocket upgrades, without publishing Docker ports.
  const socket = '/output/' + name;
  const server = createServer((client) => {
    const upstream = connect(Number(new URL(target).port), '127.0.0.1');
    client.on('error', () => client.destroy()).on('close', () => upstream.destroy());
    upstream.on('error', () => upstream.destroy()).on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  server.listen({ path: socket + '.sock', writableAll: true });
  try {
    for (let i = 0; !existsSync(socket + '.done'); i++) {
      assert(!existsSync('/output/failed') && i < 900, 'Browser did not finish ' + name);
      await wait(100);
    }
    assert.equal(
      (await db.query('select * from user_blocks where blocker_id=$1 and blocked_id=$2', ids))
        .rowCount,
      existing ? 0 : 1,
    );
    assert.deepEqual(
      (
        await db.query(
          `select handle,position_seconds::int as seconds from continue_watching_items join users on user_id=id order by handle`,
        )
      ).rows,
      [
        { handle: 'owner_a', seconds: 12 },
        { handle: 'owner_b', seconds: 42 },
      ],
    );
  } finally {
    server.close();
  }
};
module.exports.seed = seed;
