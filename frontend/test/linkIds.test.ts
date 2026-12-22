import { expect, test } from 'bun:test';
import { matchPath } from 'react-router';
import { createWatchlistPath, createReviewPath, routePaths } from '../src/shared/routing/routes';
import { commentFromHash, shortId, fullId, parseRoomInvite } from '../src/shared/routing/linkIds';

const id = '1714dbaf-afb3-438d-a59f-dfea86d37a72';
const other = 'ffffffff-ffff-4fff-bfff-ffffffffffff';

test('shared lists link to a profile handle', () => {
  const path = createWatchlistPath('wp01test03');
  expect(path).toBe('/profile/watchlist/wp01test03');
  expect(matchPath(routePaths.watchlist, path)?.params.peerHandle).toBe('wp01test03');
});
test('compact admin, review and comment links retain the exact API IDs', () => {
  for (const raw of [id, other, '00000000-0000-4000-8000-000000000000']) {
    const code = shortId(raw);
    expect(code).toMatch(/^[a-zA-Z0-9_-]{22}$/);
    expect(fullId(code)).toBe(raw);
    expect(fullId(raw)).toBe(raw);
    const review = 'review_' + raw;
    expect(createReviewPath(review)).toBe('/reviews/' + code);
    expect(fullId(code, 'review_')).toBe(review);
    expect(fullId(review, 'review_')).toBe(review);
    const comment = 'media_comment_' + raw;
    expect(commentFromHash('#comment-' + shortId(comment, 'media_comment_'))).toBe(comment);
    expect(commentFromHash('#' + comment)).toBe(comment);
  }
  expect(commentFromHash('#review-editor')).toBeNull();
});
test('room tickets accept old and compact links, reject invalid fragments', () => {
  const expected = { room: id, invitation: other };
  expect(parseRoomInvite('#join=' + shortId(id) + '.' + shortId(other))).toEqual(expected);
  expect(parseRoomInvite('#join=' + id + '.' + other)).toEqual(expected);
  expect(parseRoomInvite('#join=' + shortId(id) + '.bad')).toBeNull();
  expect(parseRoomInvite('#join=' + id + '.' + other + '.more')).toBeNull();
});
