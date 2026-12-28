const assert = require('node:assert/strict');
const web = require('/web.cjs');

module.exports = async function ({ a, rows, id, email, password, sessions, pilot }) {
  const patch = (payload) => () => web.updateProfile(payload);
  const query = (suffix) => () =>
    web.apiRequest('/profile/handle-availability?' + suffix, { credentials: 'include' });
  const verify = () => web.verifyKidsPin('0123', email);
  const denied = { code: 'KIDS_PASSWORD_INVALID' };
  await a(verify, 404, { code: 'KIDS_PIN_NOT_CONFIGURED' });
  await a(() => web.verifyKidsPin('0123', 'other@example.org'), 401);
  await a(() => web.setKidsPin('123', 'fixture-password'), 400);
  await a(() => web.removeKidsPin('incorrect'), 403, denied);
  await a(() => web.updateProfileSettings({ ratingsVisibility: null }), 400);
  await a(() => web.updateProfileSettings({ favoritesVisibility: 'public' }), 403, { cross: true });
  assert.deepEqual(await a(() => web.updateProfileSettings({ favoritesVisibility: 'public' })), {
    ratingsVisibility: 'public',
    favoritesVisibility: 'public',
  });
  await a(query('handle=admin'), 400);
  await a(query('handle=first&handle=second'), 400);
  await a(query('handle=test&extra=1'), 400);
  await a(patch({ displayName: 'Name♡' }), 400);
  await a(patch({ bio: '<tag>' }), 400);
  await rows(`insert into media_works(media_ref,slug,type) values ('work_00000000-0000-4000-8000-000000000001','first','anime');
  insert into favorites(user_id,media_ref,added_at) select id,media_ref,now() from users cross join media_works;
  insert into ratings(user_id,media_ref,value,updated_at) select id,media_ref,5,now() from users cross join media_works;
  insert into reviews(user_id,media_ref,title,body,updated_at) select id,media_ref,'first','A valid review body for the profile fixture.',now() from users cross join media_works;
  insert into review_comments(review_id,user_id,body) select review_id,user_id,'first' from reviews;
  insert into media_comments(media_ref,user_id,body) select media_ref,user_id,'second' from reviews;
  update users set sponsor_since=now(), avatar_frame='gold'`);
  const same = await a(patch({ displayName: 'Test User', handle: ' TEST_USER ', bio: ' a\n  b ' }));
  assert.equal(same.bio, 'a b');
  assert.equal(same.avatarFrame, 'gold');
  assert.equal(same.sponsorUntil, null);
  assert.deepEqual(same.counts, { ratings: 1, favorites: 1, reviews: 1, comments: 2 });
  assert.deepEqual(same.remainingChanges, { displayName: 1, handle: 1 });
  await rows('update media_comments set deleted_at=now(); update reviews set deleted_at=now()');
  const changed = await a(patch({ handle: ' FINAL_user ' }));
  assert.deepEqual(changed.counts, { ratings: 1, favorites: 1, reviews: 0, comments: 1 });
  assert.deepEqual(changed.remainingChanges, { displayName: 1, handle: 0 });
  await a(patch({ handle: 'blocked', bio: 'must not persist' }), 409, {
    code: 'PROFILE_IDENTITY_CHANGE_LIMIT',
  });
  await rows('update users set profile_changes_unlimited=true where id=$1', [id]);
  assert.deepEqual((await a(patch({ handle: 'test_user' }))).remainingChanges, {
    displayName: null,
    handle: null,
  });
  await rows('update users set profile_changes_unlimited=false where id=$1', [id]);
  if (sessions) {
    // Nest counts variation selectors with their base, PostgreSQL counts both.
    await a(patch({ bio: 'x'.repeat(300) + '\ufe0f' }), pilot ? 400 : 500, { difference: true });
    await a(() => web.setKidsPin('0123', password));
    if (pilot) await a(verify, 200, { direct: true, difference: true });
    await a(verify);
    await a(verify, 429);
    await a(() => web.removeKidsPin(password), 200, { direct: true });
    assert.equal((await a(web.getKidsPinStatus)).configured, false);
    assert.deepEqual(
      await a(web.getPrivateProfile),
      await a(web.getPrivateProfile, 200, { direct: true }),
    );
    // Keep the replacement password uncommitted until the PIN writer reaches the user lock.
    const [{ password_hash: original }] = await rows(
      'select password_hash from users where id=$1',
      [id],
    );
    await rows('begin');
    await rows('update users set password_hash=$1 where id=$2', [
      await require('../../src/auth/password').hashPassword('replacement'),
      id,
    ]);
    await Promise.all([
      a(() => web.setKidsPin('0123', password), pilot ? 403 : 200, { ...denied, difference: true }),
      (async () => {
        for (let i = 0; ; i++) {
          assert(i < 200);
          if (
            (
              await rows(
                'select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))',
              )
            ).length
          )
            break;
          await require('node:timers/promises').setTimeout(20);
        }
        await rows('commit');
      })(),
    ]);
    assert.equal(
      (await rows('select kids_pin_hash is not null configured from users where id=$1', [id]))[0]
        .configured,
      !pilot,
    );
    await rows('update users set password_hash=$1,kids_pin_hash=null where id=$2', [original, id]);
    console.log(
      'profile bio overflow / concurrent password replacement',
      pilot ? '400 / 403' : '500 / 200',
    );
  }
};

// Finish the windows opened above. Nest also charged the Telegram user's requests
// to this address. The direct rollback DELETE did not consume an Axum attempt.
module.exports.limits = async function ({
  a,
  rows,
  id,
  pilot,
  patch,
  settings,
  set,
  remove,
  handle,
}) {
  if (pilot) {
    const extra = { difference: true };
    await a(patch, 200, extra);
    await a(handle, 200, extra);
    await a(set, 200, extra);
    for (let i = 0; i < 2; i++)
      await a(() => web.removeKidsPin('incorrect'), 403, {
        ...extra,
        code: 'KIDS_PASSWORD_INVALID',
      });
  } else {
    await rows('update users set kids_pin_hash=$1 where id=$2', [
      await require('../../src/auth/password').hashPassword('0123'),
      id,
    ]);
  }
  await a(() => web.removeKidsPin('incorrect'), 403, { code: 'KIDS_PASSWORD_INVALID' });
  await a(handle);
  for (let i = 0; i < 7; i++) await a(settings);
  for (const action of [patch, settings, handle, set, remove]) await a(action, 429);
  assert.equal((await a(web.getKidsPinStatus)).configured, true);
};
