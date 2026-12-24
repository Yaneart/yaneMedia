import { afterAll, afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { Profiler } from 'react';
import type { ReviewAuthor, ReviewSummary } from '../src/entities/review';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { cleanup, fireEvent, render } = await import('@testing-library/react');
const { MemoryRouter } = await import('react-router');
const { CommentAuthor } = await import('../src/features/commenting/ui/CommentAuthor');
const { MediaReviewCard } = await import('../src/features/media-reviews/ui/MediaReviewCard');

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function active(avatarUrl: string | null, displayName = ' анна '): ReviewAuthor {
  return { state: 'active', user: { avatarUrl, displayName, handle: 'anna' } };
}

for (const kind of ['comment', 'review']) {
  test(`${kind} retries each changed avatar URL on the first commit`, () => {
    const container = document.body.appendChild(document.createElement('div'));
    const commits: (string | null)[] = [];
    const image = () => container.querySelector('img');
    function view(author: ReviewAuthor) {
      const review = {
        author,
        reviewId: 'r',
        createdAt: '2026-12-24',
        rating: null,
        excerpt: 'Text',
      } as ReviewSummary;
      return (
        <MemoryRouter>
          <Profiler id={kind} onRender={() => commits.push(image()?.getAttribute('src') ?? null)}>
            {kind === 'comment' ? (
              <CommentAuthor author={author} />
            ) : (
              <MediaReviewCard review={review} />
            )}
          </Profiler>
        </MemoryRouter>
      );
    }

    const a = 'data:image/png;base64,AA==#a';
    const b = 'data:image/png;base64,AA==#b';
    const { rerender, getByText } = render(view(active(a)), { container });
    const link = image()!.closest('a')!;
    link.focus();
    fireEvent.error(image()!);
    expect(getByText('А').closest('a')).toBe(link);
    commits.length = 0;
    rerender(view(active(b)));
    expect(commits).toEqual([b]);
    expect(document.activeElement).toBe(link);
    expect(image()!.getAttribute('loading')).toBe(kind === 'review' ? 'lazy' : null);
    expect(image()!.getAttribute('decoding')).toBe(kind === 'review' ? 'async' : null);
    rerender(view(active(a)));
    fireEvent.error(image()!);
    rerender(view(active(a, ' ')));
    expect(getByText('A').closest('a')).toBe(link);
    rerender(view(active(null, '🚀 launch')));
    expect(getByText('🚀').closest('a')).toBe(link);
    rerender(view(active(a)));
    expect(commits).toEqual([b, a, null, null, null, a]);
    rerender(view({ state: 'deleted', label: 'Удалён' }));
    expect(getByText('Удалён').closest('a')).toBeNull();
    expect(image()).toBeNull();
  });
}
