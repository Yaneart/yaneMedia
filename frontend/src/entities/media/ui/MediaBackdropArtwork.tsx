import { useEffect, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';

import type { MediaArtwork } from '../model/media';
import { getPlayerBackdropUrl } from '../model/playerBackdrop';
import { getStoredBackdropUrl } from '../model/storedBackdrop';
import { Skeleton } from '@/shared';

export type MediaBackdropArtworkProps = {
  artwork: MediaArtwork;
  className?: string;
  imageClassName?: string;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
  fit?: 'adaptive' | 'cover';
  responsive?: 'storage' | 'player' | 'hero';
  transparentBackground?: boolean;
  showLoadingSkeleton?: boolean;
  onError?: () => void;
  onPanoramicChange?: (isPanoramic: boolean) => void;
};

type MeasuredArtwork = {
  isPanoramic: boolean;
  url: string;
};

const PANORAMIC_ASPECT_RATIO = 3;
const RETRY_DELAYS_MS = [300, 1_000, 2_500] as const;
const selectBackdropUrl = {
  storage: getStoredBackdropUrl,
  player: getPlayerBackdropUrl,
  hero: (artwork: MediaArtwork, width: number) => getStoredBackdropUrl(artwork, width, 'hero'),
};

export function MediaBackdropArtwork({
  artwork,
  className,
  imageClassName,
  loading,
  fetchPriority,
  fit = 'adaptive',
  responsive,
  transparentBackground = false,
  showLoadingSkeleton = false,
  onError,
  onPanoramicChange,
}: MediaBackdropArtworkProps) {
  const [measuredArtwork, setMeasuredArtwork] = useState<MeasuredArtwork | null>(null);
  const [targetWidth, setTargetWidth] = useState(0);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ attempt: number; url: string }>();
  const containerRef = useRef<HTMLDivElement>(null);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const src =
    !responsive || fallbackUrl === artwork.url
      ? artwork.url
      : targetWidth > 0
        ? selectBackdropUrl[responsive](artwork, targetWidth)
        : undefined;
  const isLoaded = measuredArtwork !== null && measuredArtwork.url === src;
  const isPanoramic = fit === 'adaptive' && isLoaded && measuredArtwork.isPanoramic;
  const retryAttempt = retryState && retryState.url === src ? retryState.attempt : 0;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!responsive || !container) return;

    const measure = () => {
      const { clientWidth, clientHeight } = container;
      const coveredWidth =
        responsive === 'hero' && artwork.width && artwork.height
          ? Math.max(clientWidth, clientHeight * (artwork.width / artwork.height))
          : clientWidth;
      setTargetWidth(Math.ceil(coveredWidth * window.devicePixelRatio));
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(container);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [artwork.height, artwork.width, responsive]);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== undefined) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
    };
  }, [src]);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    if (!src) return;
    if (retryTimerRef.current !== undefined) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = undefined;
    }

    const image = event.currentTarget;
    const aspectRatio = image.naturalWidth / image.naturalHeight;

    const nextIsPanoramic =
      fit === 'adaptive' && Number.isFinite(aspectRatio) && aspectRatio >= PANORAMIC_ASPECT_RATIO;

    setMeasuredArtwork({
      isPanoramic: nextIsPanoramic,
      url: src,
    });
    onPanoramicChange?.(nextIsPanoramic);
  };

  const handleError = () => {
    if (!src) return;
    if (src !== artwork.url) {
      setFallbackUrl(artwork.url);
      return;
    }

    if (retryAttempt >= RETRY_DELAYS_MS.length) {
      onError?.();
      return;
    }

    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = undefined;
      setRetryState({ attempt: retryAttempt + 1, url: src });
    }, RETRY_DELAYS_MS[retryAttempt]);
  };

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={[
        'isolate overflow-hidden',
        transparentBackground ? 'bg-transparent' : 'bg-black',
        className ?? 'relative size-full',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {showLoadingSkeleton && !isLoaded && (
        <Skeleton className="absolute inset-0 size-full rounded-none" />
      )}
      {isPanoramic && (
        <img
          src={src}
          alt=""
          decoding="async"
          className="absolute inset-0 size-full scale-110 object-cover opacity-65 blur-2xl saturate-125"
        />
      )}

      {src && (
        <img
          key={`${artwork.url}:${retryAttempt}`}
          src={src}
          alt=""
          width={artwork.width}
          height={artwork.height}
          loading={loading}
          fetchPriority={fetchPriority}
          decoding="async"
          className={[
            'absolute inset-0 size-full',
            showLoadingSkeleton && !isLoaded ? 'opacity-0' : '',
            isPanoramic ? 'scale-[1.06] object-contain' : 'object-cover',
            imageClassName,
          ]
            .filter(Boolean)
            .join(' ')}
          onLoad={handleLoad}
          onError={handleError}
        />
      )}
    </div>
  );
}
