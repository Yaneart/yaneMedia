import { afterAll, afterEach, expect, test, mock } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { MediaSummary } from '../src/entities/media';
import type { ReviewDetail } from '../src/entities/review';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter } = await import('react-router');
const { AuthContext } = await import('../src/entities/auth');
const { socialQueryKeys } = await import('../src/features/social-data');
const { ReviewDiscussion } = await import('../src/features/review-discussion/ui/ReviewDiscussion');
const { MediaComments } = await import('../src/features/media-comments/ui/MediaComments');
const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await GlobalRegistrator.unregister();
});

function discussion(rows: number, loading = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 0, refetchOnMount: false } },
  });
  const user = {
    accountKey: 'viewer',
    email: null,
    displayName: 'Viewer',
    createdAt: '2026-01-01',
  };
  client.setQueryData(socialQueryKeys.privateProfile(user.accountKey), { emailVerified: true });
  const key =
    rows === 4
      ? socialQueryKeys.mediaComments('work', user)
      : socialQueryKeys.reviewComments('review', user);
  client.setQueryData(key, { pages: [{ items: [], nextCursor: null }], pageParams: [null] });
  const review = {
    reviewId: 'review',
    commentCount: 0,
    viewerActions: { canComment: true },
  } as ReviewDetail;
  render(
    <MemoryRouter initialEntries={['/?telegramIntent=comment']}>
      <QueryClientProvider client={client}>
        <AuthContext.Provider
          value={{
            state: loading ? { status: 'loading', user: null } : { status: 'authenticated', user },
            setAuthenticated() {},
            setGuest() {},
            refresh: () => Promise.resolve(),
          }}
        >
          {rows === 4 ? (
            <MediaComments active media={{ mediaRef: 'work' } as MediaSummary} />
          ) : (
            <ReviewDiscussion review={review} />
          )}
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

for (const rows of [4, 5]) {
  test(`comments (${rows} rows) announce loading once and hide both placeholders`, () => {
    discussion(rows, true);
    const label = screen.getByText('Загружаем комментарии');
    expect(label.closest('[aria-live="polite"]')).not.toBeNull();
    expect(label.parentElement!.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });
  test(`composer (${rows} rows) restores focus, links errors, keeps the draft and retries`, async () => {
    const comment = {
      commentId: 'sent',
      author: { state: 'deleted', label: 'Удалённый пользователь' },
      body: 'second draft',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      viewerActions: {},
    };
    const send = mock((_url: unknown, _init?: RequestInit) =>
      Promise.resolve(Response.json({ data: comment })),
    );
    send.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    globalThis.fetch = send as typeof fetch;
    discussion(rows);
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field.getAttribute('rows')).toBe(String(rows));
    await waitFor(() => expect(document.activeElement === field).toBe(true));
    const error = () =>
      document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent;
    const submit = () => fireEvent.submit(field.form!);
    submit();
    expect(error()).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'first draft' } });
    expect(field.hasAttribute('aria-describedby')).toBe(false);
    submit();
    await waitFor(() => expect(error()).toBeTruthy());
    expect(field.value).toBe('first draft');
    expect(field.getAttribute('aria-invalid')).toBe('false');
    fireEvent.change(field, { target: { value: '  second   draft ' } });
    await waitFor(() => expect(field.hasAttribute('aria-describedby')).toBe(false));
    submit();
    await waitFor(() => expect(field.value).toBe(''));
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(rows === 4 ? 'sent' : 'discussion-sent'),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ body: comment.body }),
    });
  });
}
