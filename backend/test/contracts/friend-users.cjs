const { generateToken, hashToken } = require('../../src/auth/token');

module.exports = async function users(db, devices, session) {
  const ids = {};
  for (const [i, name] of ['a', 'b', 'c'].entries()) {
    const token = generateToken();
    devices[name] = { [session]: token };
    ids[name] = 'aaaaaaaa-0000-4000-8000-00000000000' + (i + 1);
    await db.query(
      'insert into users(id,handle,display_name,role,email,email_verified_at) values($1,$2,$2,$3,$4,now())',
      [ids[name], 'peer_' + name, name === 'c' ? 'admin' : 'user', name + '@friends.test'],
    );
    await db.query(
      "insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 day')",
      [hashToken(token), ids[name]],
    );
  }
  return ids;
};
