import type { MediaArtwork } from './media';

const STORED_BACKDROP =
  /^(?:https?:\/\/[^/?#]+)?\/api\/v1\/media\/assets\/backdrop\/[a-f0-9]{64}\.(?:jpg|png|webp)(?=[?#]|$)/;
export const BACKDROP_VARIANT_WIDTHS = [640, 1280, 1920, 2560] as const;

export function getStoredBackdropUrl({ url, width }: MediaArtwork, targetWidth: number): string {
  const variantWidth = BACKDROP_VARIANT_WIDTHS.find((candidate) => candidate >= targetWidth);
  if (!variantWidth || (width && variantWidth >= width)) return url;

  return url.replace(STORED_BACKDROP, (path) => `${path}/player-v1/${variantWidth}`);
}
