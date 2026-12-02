import { expect, test } from 'bun:test';
import { getCardPosterSrcSet, getCardPosterUrl } from '../src/entities/media/model/cardPoster';

test('keeps the smaller TMDB poster size through the artwork proxy', () => {
  const source = 'https://image.tmdb.org/t/p/original/poster.jpg';
  const proxy = `/api/v1/media/artwork/external?${new URLSearchParams({ url: source })}`;
  const expected = 'https://image.tmdb.org/t/p/w500/poster.jpg';

  expect(getCardPosterUrl(source)).toBe(expected);
  expect(new URL(getCardPosterUrl(proxy), 'https://example.test').searchParams.get('url')).toBe(
    expected,
  );
  expect(getCardPosterUrl('/api/v1/media/assets/poster/local.webp')).toBe(
    '/api/v1/media/assets/poster/local.webp',
  );
});

test('uses real derivative widths for local artwork and retains the original candidate', () => {
  const url = `https://example.test/api/v1/media/assets/poster/${'a'.repeat(64)}.webp`;
  expect(getCardPosterSrcSet({ url, width: 512 })).toBe(
    `${url}/card-v1/192 192w, ${url}/card-v1/384 384w, ${url} 512w`,
  );
  expect(getCardPosterSrcSet({ url, width: 140 })).toBeUndefined();
  expect(getCardPosterSrcSet({ url })).toBeUndefined();
});

test('uses TMDB widths through the artwork proxy and leaves other providers unchanged', () => {
  const source = 'https://image.tmdb.org/t/p/w500/poster.jpg';
  const proxy = `/api/v1/media/artwork/external?${new URLSearchParams({ url: source })}`;
  const srcSet = getCardPosterSrcSet({ url: proxy });
  expect(
    srcSet?.split(', ').map((candidate) => {
      const [url, width] = candidate.split(' ');
      return [new URL(url!, 'https://example.test').searchParams.get('url'), width];
    }),
  ).toEqual([185, 342, 500].map((width) => [source.replace('w500', `w${width}`), `${width}w`]));
  expect(getCardPosterSrcSet({ url: 'https://shikimori.one/poster.jpg' })).toBeUndefined();
});
