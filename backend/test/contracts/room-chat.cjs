const assert = require('node:assert/strict');
const { advance } = require('./room-life.cjs');

module.exports = async ({
  db,
  ids,
  get,
  post,
  roomPath,
  ticket,
  frames,
  snapshot,
  before,
  label,
  pair,
  open,
  disconnect,
}) => {
  const room = await post('a', '', { mediaRef: 'tmdb:123', control: 'all', episode: null }, 201);
  const path = roomPath(room);
  const chat = path + '/chat';
  const react = path + '/reactions';
  const notice = 'chat:' + room.id;
  const reaction = (emoji) => 'reaction:' + room.id + ':' + emoji;
  const read = async (user, status = 200, options) => {
    const messages = await get(user, '/rooms' + chat, status, options);
    for (const m of messages ?? []) {
      assert.match(label(m.id), /^[0-9a-f-]{36}$/);
      assert.equal(m.mine, m.userId === ids[user]);
    }
    return messages;
  };
  const send = (user, text, status = 204, options) =>
    post(user, chat, { text, userId: ids.c }, status, options);
  const join = async () => {
    const t = ticket(await post('a', path + '/invite', { userId: ids.b }, 200));
    await post('b', path + '/join', t, 200);
  };
  const denied = async (user) => {
    await read(user, 404);
    await send(user, 'outside', 404);
    await post(user, react, { emoji: '🔥' }, 404);
  };
  await read('guest', 401);
  await send('guest', 'guest', 401);
  await denied('c');
  await denied('b');
  await send('a', 'before');
  await frames(['rooms', notice], 0);
  await join();
  await frames(2, 2);
  assert.deepEqual(await read('b'), []);
  await db.query('update users set banned_at=now() where id=$1', [ids.b]);
  await read('b', 401);
  await send('b', 'ban', 401);
  await db.query('update users set banned_at=null where id=$1', [ids.b]);
  await send('b', 'csrf', 403, { noCsrf: true });
  await post('b', react, { emoji: '🔥' }, 403, { noCsrf: true });
  for (const text of [42, null, '', ' \uFEFF\n', 'a'.repeat(501), ' ' + '❤️'.repeat(500)])
    await send('b', text, 400);
  for (const emoji of ['❤', 'bad', 42]) await post('a', react, { emoji }, 400);
  await frames(0, 0);
  const emojis = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🍿', '👏', '😱', 'yane-star'];
  await send('b', '  hello ');
  await post('b', react, { emoji: emojis[0] });
  await send('b', '❤️'.repeat(500));
  await send('b', 'repeat');
  await send('b', 'repeat');
  advance(1001);
  await send('b', 'last');
  for (const emoji of emojis.slice(1)) await post('b', react, { emoji });
  await send('b', 'spam', 429, { retry: 9 });
  await post('b', react, { emoji: '🔥' }, 429, { retry: 4 });
  const expected = [
    notice,
    reaction(emojis[0]),
    ...Array(4).fill(notice),
    ...emojis.slice(1).map(reaction),
  ];
  await frames(expected, expected);
  const history = await read('b');
  assert.deepEqual(
    history.map((m) => m.text),
    ['hello', '❤️'.repeat(500), 'repeat', 'repeat', 'last'],
  );
  assert.equal(history[0].sentAt, room.serverTime);
  assert.equal(new Set(history.map((m) => m.id)).size, 5);
  assert.deepEqual(
    (await read('a')).slice(1),
    history.map((m) => ({ ...m, mine: false })),
  );
  await disconnect('b');
  await send('a', 'missed');
  await post('a', react, { emoji: 'yane-love' });
  await frames([notice, reaction('yane-love')], 0);
  await open('b');
  const recovered = await read('b');
  assert.equal(recovered.at(-1).text, 'missed');
  assert.deepEqual(await read('b'), recovered);
  await frames(0, 0);
  advance(4999);
  await post('b', react, { emoji: '🔥' }, 429, { retry: 1 });
  advance(5000);
  await post('b', react, { emoji: '🔥' });
  await post('b', react, { emoji: '🔥' }, 429, { retry: 2 });
  await frames([reaction('🔥')], [reaction('🔥')]);
  await post('b', path + '/leave');
  await denied('b');
  await join();
  await frames(3, 3);
  assert.deepEqual(await read('b'), []);
  advance(9999);
  await send('b', 'spam', 429, { retry: 1 });
  advance(10000);
  await get('a');
  await frames(1, 1);
  await send('b', 'boundary');
  await frames([notice], [notice]);
  advance(15000);
  await get('a');
  await frames(1, 1);
  const texts = Array.from({ length: 51 }, (_, i) => String(i));
  for (const [i, text] of texts.entries()) {
    if (i % 5 === 0 && i) advance(15000 + Math.floor(i / 5) * 10000);
    await send('a', text);
  }
  const batch = Array(51).fill(notice);
  await frames(batch, batch);
  for (const user of ['a', 'b'])
    assert.deepEqual(
      (await read(user)).map((m) => m.text),
      texts.slice(1),
    );
  assert.deepEqual(await snapshot(), before);
  await pair('a', 'b', 'block');
  await denied('b');
  await frames(1, 1);
  await send('a', 'private');
  await post('a', react, { emoji: '🔥' });
  await frames([notice, reaction('🔥')], 0);
  await db.query("update sessions set expires_at=now()-interval '1 minute' where user_id=$1", [
    ids.a,
  ]);
  await read('a', 401, { expiredUser: ids.a });
  await frames(0, 0);
};
