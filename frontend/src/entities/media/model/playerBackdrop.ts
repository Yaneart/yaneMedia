import type { MediaArtwork } from './media';
import { BACKDROP_VARIANT_WIDTHS, getStoredBackdropUrl } from './storedBackdrop';

const EXTERNAL_ARTWORK = '/api/v1/media/artwork/external?';
const TMDB_BACKDROP =
  /^(https?:\/\/(?:image\.tmdb\.org|media\.themoviedb\.org)\/t\/p\/)(?:original|w\d+)\//;
const TMDB_WIDTHS = [300, 780, 1280];

export function getPlayerBackdropUrl(artwork: MediaArtwork, targetWidth: number): string {
  const { url, width } = artwork;
  const proxy = url.includes(EXTERNAL_ARTWORK) ? new URL(url, 'http://localhost') : undefined;
  const source = proxy?.searchParams.get('url') ?? url;
  const isTmdb = TMDB_BACKDROP.test(source);
  if (!isTmdb && !proxy) return getStoredBackdropUrl(artwork, targetWidth);

  const variantWidth = (isTmdb ? TMDB_WIDTHS : BACKDROP_VARIANT_WIDTHS).find(
    (candidate) => candidate >= targetWidth,
  );
  if (!variantWidth || (width && variantWidth >= width)) return url;

  const variant = isTmdb ? source.replace(TMDB_BACKDROP, `$1w${variantWidth}/`) : undefined;
  if (!proxy) return variant ?? url;

  if (variant) {
    if (variant === source) return url;
    proxy.searchParams.set('url', variant);
  } else {
    proxy.pathname = proxy.pathname.replace(/\/external$/, '/backdrop');
    proxy.searchParams.set('width', String(variantWidth));
  }

  return url.startsWith('/') ? `${proxy.pathname}${proxy.search}${proxy.hash}` : proxy.href;
}
