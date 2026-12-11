import type { MediaArtwork } from './media';

const STORED_BACKDROP =
  /^(?:https?:\/\/[^/?#]+)?\/api\/v1\/media\/assets\/backdrop\/[a-f0-9]{64}\.(?:jpg|png|webp)(?=[?#]|$)/;
export const BACKDROP_VARIANT_WIDTHS = [640, 1280, 1920, 2560] as const;
const HERO_VARIANT_WIDTHS = [640, 960, 1280, 1920, 2560, 2880] as const;

export function getStoredBackdropUrl(
  { url, width }: MediaArtwork,
  targetWidth: number,
  profile: 'player' | 'hero' = 'player',
): string {
  const widths = profile === 'hero' ? HERO_VARIANT_WIDTHS : BACKDROP_VARIANT_WIDTHS;
  const variantWidth = widths.find((candidate) => candidate >= targetWidth);
  if (!variantWidth || (width && variantWidth >= width)) return url;

  return url.replace(STORED_BACKDROP, (path) => `${path}/${profile}-v1/${variantWidth}`);
}
