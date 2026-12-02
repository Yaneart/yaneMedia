import type { MediaArtwork } from './media';

const LOCAL_BACKDROP =
  /\/api\/v1\/media\/assets\/backdrop\/[a-f0-9]{64}\.(?:jpg|png|webp)(?=[?#]|$)/;
const EXTERNAL_ARTWORK = '/api/v1/media/artwork/external?';
const TMDB_BACKDROP =
  /^(https?:\/\/(?:image\.tmdb\.org|media\.themoviedb\.org)\/t\/p\/)(?:original|w\d+)\//;
const TMDB_WIDTHS = [300, 780, 1280];
const VARIANT_WIDTHS = [640, 1280, 1920, 2560];

export function getPlayerBackdropUrl({ url, width }: MediaArtwork, targetWidth: number): string {
  const proxy = url.includes(EXTERNAL_ARTWORK) ? new URL(url, 'http://localhost') : undefined;
  const source = proxy?.searchParams.get('url') ?? url;
  const isTmdb = TMDB_BACKDROP.test(source);
  const variantWidth = (isTmdb ? TMDB_WIDTHS : VARIANT_WIDTHS).find(
    (candidate) => candidate >= targetWidth,
  );
  if (!variantWidth || (width && variantWidth >= width)) return url;

  if (isTmdb) {
    const variant = source.replace(TMDB_BACKDROP, `$1w${variantWidth}/`);
    if (!proxy) return variant;
    if (variant === source) return url;
    proxy.searchParams.set('url', variant);
  } else if (proxy) {
    proxy.pathname = proxy.pathname.replace(/\/external$/, '/backdrop');
    proxy.searchParams.set('width', String(variantWidth));
  } else {
    return url.replace(LOCAL_BACKDROP, (path) => `${path}/player-v1/${variantWidth}`);
  }

  return url.startsWith('/') ? `${proxy.pathname}${proxy.search}${proxy.hash}` : proxy.href;
}
