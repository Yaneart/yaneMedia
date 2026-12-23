import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { MediaSummary } from '@/entities/media';
import type { ReviewDraft } from '@/entities/review';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { act, cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { createMemoryRouter, RouterProvider } = await import('react-router');

const media: MediaSummary = {
  mediaRef: 'work_00000000-0000-4000-8000-000000000001' as MediaSummary['mediaRef'],
  title: 'Film',
  slug: 'film',
  type: 'movie',
  genres: [],
};
const reviewId = 'review_00000000-0000-4000-8000-000000000002';
const updatedAt = '2026-12-01T00:00:00Z';
const save = (_id: string, draft: ReviewDraft) =>
  Promise.resolve({ ...draft, reviewId, updatedAt });
const createReview = mock(save);
const updateReview = mock(save);
mock.module('@/entities/review', () => ({ createReview, updateReview, deleteReview: mock() }));
mock.module('@/entities/auth', () => ({
  useAuth: () => ({ state: { status: 'authenticated', user: {} } }),
  getAuthAccountKey: () => 'viewer',
}));
mock.module('@/features/social-data', () => ({
  privateProfileQueryOptions: () => ({
    queryKey: ['profile'],
    queryFn: async () => ({ emailVerified: true, handle: 'viewer' }),
  }),
  ownReviewForMediaQueryOptions: () => ({ queryKey: ['mine'], queryFn: async () => null }),
  socialQueryKeys: { ownReviewForMedia: () => ['mine'], ownReview: () => ['review'] },
  invalidateAfterSocialMutation: mock(),
}));
mock.module('@/features/social-access', () => ({
  useRestoreSocialAction: mock(),
  describeSocialAccessError: mock(),
  SocialLoginLink: () => null,
}));
mock.module('@/features/user-rating', () => ({ UserRating: () => null }));
mock.module('@/features/media-comments', () => ({ MediaComments: () => null }));
mock.module('@/features/media-reviews', () => ({ MediaReviews: () => null }));
const { MediaCommunity } = await import('../src/pages/media/ui/MediaCommunity');

afterAll(() => {
  cleanup();
  GlobalRegistrator.unregister();
});

test('keeps the review draft across tabs, saves edits and follows comment links', async () => {
  const client = new QueryClient();
  const router = createMemoryRouter([{ path: '/', element: <MediaCommunity media={media} /> }]);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const reviews = screen.getByRole('tab', { name: 'Рецензии' });
  const comments = screen.getByRole('tab', { name: 'Комментарии' });
  expect(screen.queryByLabelText('Заголовок')).toBeNull();
  fireEvent.click(reviews);
  fireEvent.click(await screen.findByText('Написать рецензию'));
  const body = 'В фильме особенно запомнилась музыка.';
  fireEvent.change(screen.getByLabelText('Заголовок'), { target: { value: 'Музыка' } });
  fireEvent.change(screen.getByLabelText('Текст рецензии'), { target: { value: body } });
  fireEvent.click(comments);
  expect(comments.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(comments, { key: 'ArrowRight' });
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Текст рецензии' }).value).toBe(
    body,
  );
  fireEvent.click(screen.getByText('Опубликовать рецензию'));
  await screen.findByText('Рецензия опубликована.');
  expect(createReview).toHaveBeenCalledWith(media.mediaRef, {
    title: 'Музыка',
    body,
    isSpoiler: false,
  });
  fireEvent.change(screen.getByLabelText('Заголовок'), { target: { value: 'Саундтрек' } });
  fireEvent.click(screen.getByText('Сохранить изменения'));
  await screen.findByText('Изменения сохранены.');
  expect(updateReview).toHaveBeenCalledWith(reviewId, {
    title: 'Саундтрек',
    body,
    isSpoiler: false,
    expectedUpdatedAt: updatedAt,
  });
  await act(() => router.navigate('/#media_comment_00000000-0000-4000-8000-000000000003'));
  expect(comments.getAttribute('aria-selected')).toBe('true');
  cleanup();
  router.dispose();
  client.clear();
});
