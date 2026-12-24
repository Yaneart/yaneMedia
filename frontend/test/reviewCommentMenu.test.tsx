import { afterAll, afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { ReviewDetail } from '../src/entities/review';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter } = await import('react-router');
const { AuthContext } = await import('../src/entities/auth');
const { socialQueryKeys } = await import('../src/features/social-data');
const { ReviewDiscussion } = await import('../src/features/review-discussion/ui/ReviewDiscussion');

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function renderDiscussion() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const items = ['first', 'second'].map((commentId) => ({
    commentId,
    author: { state: 'deleted', label: 'Удалённый пользователь' },
    body: commentId,
    createdAt: '2026-12-20T10:00Z',
    updatedAt: '2026-12-22T10:00Z',
    viewerActions: { canEdit: true, canDelete: true, canReport: false, canModerate: false },
  }));
  const review = {
    reviewId: 'r',
    commentCount: items.length,
    viewerActions: { canComment: false },
  } as ReviewDetail;
  client.setQueryData(socialQueryKeys.reviewComments(review.reviewId, 'guest'), {
    pages: [{ items, nextCursor: null }],
    pageParams: [null],
  });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AuthContext.Provider
          value={{
            state: { status: 'guest', user: null },
            setAuthenticated() {},
            setGuest() {},
            refresh: () => Promise.resolve(),
          }}
        >
          <ReviewDiscussion review={review} />
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return screen.getAllByRole('button', { name: 'Действия с комментарием' });
}

test('Escape closes the menu while focus is still on its trigger', () => {
  const [trigger] = renderDiscussion();
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(screen.queryAllByRole('menu')).toHaveLength(0);
  expect(document.activeElement === trigger).toBe(true);
});

test('arrow navigation stays inside the menu and Escape restores focus', async () => {
  const [trigger] = renderDiscussion();
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const [edit, remove] = screen.getAllByRole('menuitem');
  await waitFor(() => expect(document.activeElement === edit).toBe(true));
  for (const [key, target] of [
    ['ArrowUp', remove],
    ['ArrowDown', edit],
    ['End', remove],
    ['Home', edit],
  ] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement === target).toBe(true);
  }
  fireEvent.keyDown(edit, { key: 'Escape' });
  expect(screen.queryAllByRole('menu')).toHaveLength(0);
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
});

test('leaving the group and outside pointer presses dismiss without stealing focus', () => {
  const [first, second] = renderDiscussion();
  first.focus();
  fireEvent.click(first);
  act(() => second.focus());
  expect(first.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(second);
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  fireEvent.pointerDown(document.body);
  expect(screen.queryAllByRole('menu')).toHaveLength(0);
  expect(document.activeElement === second).toBe(true);
});
