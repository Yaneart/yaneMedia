import type { MediaArtwork } from './media';

const TMDB_CARD_POSTER =
  /^(https?:\/\/(?:image\.tmdb\.org|media\.themoviedb\.org)\/t\/p\/)(?:original|w780|w500)\//;
const LOCAL_POSTER = /\/api\/v1\/media\/assets\/poster\/[a-f0-9]{64}\.(?:jpg|png|webp)(?=[?#]|$)/;
const LOCAL_CARD_WIDTHS = [192, 384, 512] as const;

function getTmdbPosterUrl(url: string, width: number): string {
  const size = `$1w${width}/`;
  if (!url.includes('/api/v1/media/artwork/external?')) {
    return url.replace(TMDB_CARD_POSTER, size);
  }

  const proxy = new URL(url, 'http://localhost');
  const source = proxy.searchParams.get('url');
  if (!source || !TMDB_CARD_POSTER.test(source)) return url;
  proxy.searchParams.set('url', source.replace(TMDB_CARD_POSTER, size));
  return url.startsWith('/') ? `${proxy.pathname}${proxy.search}${proxy.hash}` : proxy.href;
}

export function getCardPosterUrl(url: string): string {
  return getTmdbPosterUrl(url, 500);
}

export function getCardPosterSrcSet({ url, width }: MediaArtwork): string | undefined {
  if (width && width > LOCAL_CARD_WIDTHS[0] && LOCAL_POSTER.test(url)) {
    return [
      ...LOCAL_CARD_WIDTHS.filter((size) => size < width).map(
        (size) => `${url.replace(LOCAL_POSTER, (path) => `${path}/card-v1/${size}`)} ${size}w`,
      ),
      `${url} ${width}w`,
    ].join(', ');
  }

  const small = getTmdbPosterUrl(url, 185);
  if (small === url) return undefined;
  return `${small} 185w, ${getTmdbPosterUrl(url, 342)} 342w, ${getCardPosterUrl(url)} 500w`;
}

export function getWatchPosterSrcSet(poster: MediaArtwork): string | undefined {
  const { url } = poster;
  const cardSources = getCardPosterSrcSet(poster);
  const tiny = getTmdbPosterUrl(url, 92);
  if (tiny !== url) return `${tiny} 92w, ${cardSources}, ${getTmdbPosterUrl(url, 780)} 780w`;
  if (cardSources || !url.includes('/api/v1/media/artwork/external?')) return cardSources;

  const proxy = new URL(url, 'http://localhost');
  proxy.pathname = proxy.pathname.replace(/\/external$/, '/poster');
  return [96, ...LOCAL_CARD_WIDTHS]
    .map((width) => {
      proxy.searchParams.set('width', String(width));
      const variant = url.startsWith('/') ? `${proxy.pathname}${proxy.search}` : proxy.href;
      return `${variant} ${width}w`;
    })
    .join(', ');
}
