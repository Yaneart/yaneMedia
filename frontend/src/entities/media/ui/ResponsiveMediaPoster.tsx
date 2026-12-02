import { useEffect, useState } from 'react';
import { getWatchPosterSrcSet } from '../model/cardPoster';
import type { MediaSummary } from '../model/media';
import { MediaPosterFallback } from './MediaPosterFallback';

export function ResponsiveMediaPoster({
  media,
  sizes,
  alt = '',
  loading = 'lazy',
  fetchPriority,
}: {
  media: Pick<MediaSummary, 'mediaRef' | 'title' | 'type' | 'poster'>;
  sizes: string;
  alt?: string;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!failedUrl) return;
    const retry = () => setFailedUrl(null);
    const timer = window.setTimeout(retry, 10_000);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [failedUrl]);

  const poster = media.poster;
  const srcSet = poster && poster.url !== fallbackUrl ? getWatchPosterSrcSet(poster) : undefined;

  return (
    <>
      <MediaPosterFallback mediaRef={media.mediaRef} title={media.title} type={media.type} />
      {poster && poster.url !== failedUrl && (
        <img
          key={srcSet ? 'responsive' : 'original'}
          sizes={srcSet ? sizes : undefined}
          srcSet={srcSet}
          src={poster.url}
          alt={alt}
          width={poster.width}
          height={poster.height}
          loading={loading}
          fetchPriority={fetchPriority}
          decoding="async"
          className="absolute inset-0 size-full object-cover"
          onError={() => {
            if (srcSet) setFallbackUrl(poster.url);
            else setFailedUrl(poster.url);
          }}
        />
      )}
    </>
  );
}
