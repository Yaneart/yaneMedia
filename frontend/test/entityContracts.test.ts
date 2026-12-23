import { afterEach, expect, test } from 'bun:test';
import { isCanonicalMediaRef, type MediaSummaryDto } from '@/entities/media';
import { getMediaComments, type MediaCommentDto } from '@/entities/media-comment';
import { getProfileRatings, getPublicFavorites } from '@/entities/profile';
import { getOwnRating, type RatingDto } from '@/entities/rating';
import { getReview, type ReviewAuthorDto, type ReviewDetailDto } from '@/entities/review';
import { getReviewComments, type ReviewCommentDto } from '@/entities/review-comment';
import { API_BASE_URL } from '@/shared/api/apiConfig';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function respond(data: unknown) {
  globalThis.fetch = (async () => Response.json({ data })) as typeof fetch;
}

const media: MediaSummaryDto = {
  mediaRef: 'work_00000000-0000-4000-8000-000000000001',
  slug: 'film',
  type: 'movie',
  title: 'Film',
  genres: ['Drama'],
  poster: { url: '/art/poster.webp', width: 200, height: 300 },
  backdrop: { url: 'https://cdn.example/backdrop.webp' },
  rating: { value: 7, scale: 10 },
};
const createdAt = '2026-10-14T10:00:00.000Z';
const dates = { createdAt, updatedAt: createdAt };
const viewerActions = { canEdit: false, canDelete: false, canReport: true, canModerate: false };

function review(author: ReviewAuthorDto): ReviewDetailDto {
  return {
    ...dates,
    reviewId: 'review_00000000-0000-4000-8000-000000000001',
    media,
    author,
    title: 'Review',
    body: 'Text',
    bodyState: 'visible',
    isSpoiler: false,
    rating: null,
    commentCount: 1,
    viewerActions: { ...viewerActions, canComment: true },
  };
}

function active(avatarUrl: string | null): ReviewAuthorDto {
  return {
    state: 'active',
    user: { handle: 'user', displayName: 'User', avatarUrl, isAdmin: true },
  };
}

const deleted: ReviewAuthorDto = { state: 'deleted', label: 'Deleted user' };
const absolute = 'https://cdn.example/avatar.webp';
for (const [name, author, expected] of [
  ['deleted', deleted, deleted],
  ['no avatar', active(null), active(null)],
  ['absolute URL', active(absolute), active(absolute)],
  ['root path', active('/avatar.webp'), active(new URL('/avatar.webp', API_BASE_URL).href)],
] as const) {
  test(`reviews and both discussions map the same author for ${name}`, async () => {
    const dto = review(author);
    respond(dto);
    expect((await getReview(dto.reviewId)).author).toEqual(expected);

    const comment: ReviewCommentDto = {
      ...dates,
      commentId: 'c',
      author,
      body: 'Text',
      viewerActions,
    };
    respond({ items: [comment], nextCursor: null, newerCursor: 'next' });
    const discussion = await getReviewComments(dto.reviewId, null, 20, undefined);
    expect(discussion.items[0]?.author).toEqual(expected);

    const mediaComment: MediaCommentDto = {
      ...comment,
      deleted: false,
      parentCommentId: null,
      viewerActions: { ...viewerActions, canReply: true },
    };
    respond({ items: [mediaComment], nextCursor: null });
    const comments = await getMediaComments(media.mediaRef, null, 20);
    expect(comments.items[0]?.author).toEqual(expected);
  });
}

test('favorites, profile ratings, own rating and review map the same media card', async () => {
  if (!isCanonicalMediaRef(media.mediaRef)) throw new Error('Invalid media fixture');
  const expected = {
    ...media,
    mediaRef: media.mediaRef,
    poster: { ...media.poster, url: new URL('/art/poster.webp', API_BASE_URL).href },
  };
  respond({ items: [media], nextCursor: null });
  expect((await getPublicFavorites('user', null, 20)).items[0]).toEqual(expected);

  const rating = { ...dates, media, value: 9 } as const satisfies RatingDto;
  respond({ items: [rating], nextCursor: null });
  const ratings = await getProfileRatings({ kind: 'private' }, null, 20);
  expect(ratings.items[0]).toEqual({ ...rating, media: expected });
  respond({ rating });
  expect(await getOwnRating(media.mediaRef)).toEqual({ ...rating, media: expected });

  const dto = review(deleted);
  respond(dto);
  expect((await getReview(dto.reviewId)).media).toEqual(expected);
});
