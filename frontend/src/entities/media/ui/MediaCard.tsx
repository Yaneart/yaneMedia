import { FavoriteFilledIcon, FavoriteIcon, IconButton } from '@/shared';
import { MediaPosterFallback } from './MediaPosterFallback';
import { MediaLink } from './MediaLink';
import type { MediaSummary } from '../model/media';
import { getCardPosterSrcSet, getCardPosterUrl } from '../model/cardPoster';
import { useEffect, useState, type ReactNode } from 'react';

export type MediaCardProps = {
  media: MediaSummary;
  isFavorite: boolean;
  favoriteDisabled?: boolean;
  onFavoriteChange: () => void;
  posterOverlay?: ReactNode;
  metadataLabel?: string;
  kids?: boolean;
};

export function MediaCard({
  media,
  isFavorite,
  favoriteDisabled = false,
  onFavoriteChange,
  posterOverlay,
  metadataLabel,
  kids,
}: MediaCardProps) {
  const [fallbackPosterUrl, setFallbackPosterUrl] = useState<string | null>(null);
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!failedPosterUrl) return;
    const retry = window.setTimeout(() => setFailedPosterUrl(null), 10_000);
    return () => window.clearTimeout(retry);
  }, [failedPosterUrl]);

  const poster = media.poster;
  const canShowPoster = poster !== undefined && poster.url !== failedPosterUrl;
  const srcSet =
    poster && poster.url !== fallbackPosterUrl ? getCardPosterSrcSet(poster) : undefined;

  const metadata = [metadataLabel, media.year, media.rating?.value].filter(
    (value) => value !== undefined,
  );
  const FavoriteStateIcon = isFavorite ? FavoriteFilledIcon : FavoriteIcon;

  return (
    <article className="relative min-w-0">
      <MediaLink
        mediaRef={media.mediaRef}
        summary={media}
        kids={kids}
        aria-label={`Открыть ${media.title}${metadataLabel ? `, ${metadataLabel}` : ''}`}
        className={[
          'group/card block w-full min-w-0 text-left',
          'transition-transform duration-200 ease-out',
          'active:scale-[0.99] active:duration-75',
          'motion-reduce:transform-none motion-reduce:transition-none',
        ].join(' ')}
      >
        <div className="relative aspect-2/3 overflow-hidden rounded-card border border-context-border bg-surface-elevated">
          {canShowPoster ? (
            <img
              key={srcSet ? 'responsive' : 'fallback'}
              loading="lazy"
              sizes={srcSet ? 'auto, (max-width: 64rem) 45vw, 16rem' : undefined}
              srcSet={srcSet}
              src={getCardPosterUrl(poster.url)}
              alt=""
              width={poster.width}
              height={poster.height}
              decoding="async"
              className={[
                'size-full object-cover transition-transform duration-300 ease-out',
                'group-hover/card:scale-[1.015] group-active/card:scale-[1.005]',
                'motion-reduce:transform-none motion-reduce:transition-none',
              ].join(' ')}
              onError={(event) => {
                if (srcSet && event.currentTarget.currentSrc !== event.currentTarget.src) {
                  setFallbackPosterUrl(poster.url);
                } else {
                  setFailedPosterUrl(poster.url);
                }
              }}
            />
          ) : (
            <MediaPosterFallback mediaRef={media.mediaRef} title={media.title} type={media.type} />
          )}
          {posterOverlay}
        </div>

        <p className="mt-2 truncate font-semibold text-text-primary">{media.title}</p>

        {metadata.length > 0 && (
          <p className="mt-1 text-caption text-text-secondary">{metadata.join(' · ')}</p>
        )}
      </MediaLink>

      <IconButton
        variant="bare"
        size="small"
        aria-label={
          kids
            ? `${isFavorite ? 'Убрать из любимого' : 'В любимое'}: ${media.title}`
            : isFavorite
              ? `Удалить «${media.title}» из избранного`
              : `Добавить «${media.title}» в избранное`
        }
        aria-pressed={isFavorite}
        disabled={favoriteDisabled}
        className={[
          'absolute right-2 top-2 rounded-full border border-white/25',
          'hover:border-watermark/70 hover:bg-black/75',
          kids ? 'bg-black/75 text-(--kids-heart)' : 'bg-black/65 text-white hover:text-watermark',
          'focus-visible:border-white/80 focus-visible:bg-black/75 focus-visible:outline-none',
          'focus-visible:ring-2 focus-visible:ring-white/70',
          'transition-[transform,background-color,border-color,color] duration-200 ease-out',
          'hover:scale-110 active:scale-95 active:duration-75',
          'motion-reduce:transform-none motion-reduce:transition-none',
        ].join(' ')}
        onClick={onFavoriteChange}
      >
        <FavoriteStateIcon
          className={[
            'size-5 transition-[transform,color] duration-200 ease-out motion-reduce:transform-none motion-reduce:transition-none',
            isFavorite ? 'scale-110' : 'scale-100',
            isFavorite && !kids && 'text-watermark',
          ].join(' ')}
        />
      </IconButton>
    </article>
  );
}
