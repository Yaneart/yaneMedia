import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { MediaCard, MediaLandscapeArtwork, MediaLink, type MediaSummary } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { RestorableContentRow } from '@/features/scroll-restoration';
import {
  CloseIcon,
  EmptyState,
  ErrorState,
  LoadingState,
  MediaGrid,
  PlayIcon,
  SearchIcon,
  Skeleton,
} from '@/shared';
import { kidsFeedQuery, kidsSearchQuery } from './kidsApi';

export function KidsPage() {
  const [params, setParams] = useSearchParams();
  const title = (params.get('q') ?? '').slice(0, 100);
  const trimmed = title.trim();
  const searchTerm = trimmed.length >= 2 ? trimmed : '';
  const isSearching = Boolean(searchTerm);
  const [settledTerm, setSettledTerm] = useState(searchTerm);
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement === searchInput.current) {
        searchInput.current?.scrollIntoView({ block: 'nearest' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isSearching]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledTerm(searchTerm), 300);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);
  const feed = useQuery(kidsFeedQuery);
  const search = useQuery({
    ...kidsSearchQuery(searchTerm),
    enabled: Boolean(searchTerm) && searchTerm === settledTerm,
  });
  const favorites = useFavorites();
  const card = (media: MediaSummary) => (
    <MediaCard
      key={media.mediaRef}
      kids
      media={media}
      isFavorite={favorites.isFavorite(media.mediaRef)}
      favoriteDisabled={
        !favorites.canUpdateFavorites || favorites.isFavoriteUpdating(media.mediaRef)
      }
      onFavoriteChange={() => favorites.toggleFavorite(media.mediaRef)}
    />
  );
  const featured = feed.data?.featured;

  return (
    <div className="kids-page">
      {!isSearching && featured && (
        <section className="kids-hero home-hero-height" aria-labelledby="kids-featured">
          <div className="kids-hero-art">
            <MediaLandscapeArtwork
              media={featured}
              variant="hero"
              backdropFit="cover"
              backdropClassName="object-[55%_38%] sm:object-[center_40%]"
              allowPosterFallback={false}
            />
          </div>
          <div className="kids-hero-overlay home-hero-overlay" />
          <div className="kids-frame mx-auto px-page">
            <div className="kids-hero-copy">
              <h1 id="kids-featured" data-page-heading tabIndex={-1} className="kids-hero-title">
                {featured.title}
              </h1>
              {featured.shortDescription && (
                <p className="kids-hero-description line-clamp-3">{featured.shortDescription}</p>
              )}
              <MediaLink
                kids
                mediaRef={featured.mediaRef}
                summary={featured}
                className="kids-watch"
              >
                <PlayIcon aria-hidden="true" className="size-5" /> Смотреть
              </MediaLink>
            </div>
          </div>
        </section>
      )}
      {!isSearching && !featured && feed.isPending && !feed.isPaused && (
        <Skeleton className="kids-hero-placeholder home-hero-height" />
      )}
      <div className="kids-catalog kids-frame mx-auto px-page">
        <div className="kids-toolbar">
          {isSearching ? (
            <h1 data-page-heading tabIndex={-1} className="kids-page-title">
              Результаты поиска
            </h1>
          ) : null}
          <form
            role="search"
            className="kids-search"
            onSubmit={(event) => {
              event.preventDefault();
              setSettledTerm(searchTerm);
            }}
          >
            <SearchIcon aria-hidden="true" className="size-5 shrink-0" />
            <input
              ref={searchInput}
              type="search"
              maxLength={100}
              autoComplete="off"
              aria-label="Найти мультик"
              placeholder="Найти мультик"
              value={title}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setParams(value ? { q: value } : {}, { replace: true, preventScrollReset: true });
              }}
              className="min-w-0 flex-1 bg-transparent outline-none"
            />
            {title && (
              <button
                type="button"
                className="kids-search-clear"
                aria-label="Очистить поиск"
                onClick={() => {
                  setParams({}, { replace: true, preventScrollReset: true });
                  searchInput.current?.focus();
                }}
              >
                <CloseIcon aria-hidden="true" className="size-5" />
              </button>
            )}
          </form>
        </div>

        {isSearching ? (
          <div>
            {settledTerm !== searchTerm || (search.isPending && !search.isPaused) ? (
              <LoadingState label="Ищем мультики" />
            ) : search.isPaused ? (
              <EmptyState title="Нет подключения к сети" />
            ) : search.isError ? (
              <ErrorState title="Не удалось найти мультики" onRetry={() => void search.refetch()} />
            ) : search.data?.length ? (
              <MediaGrid virtualized>{search.data.map(card)}</MediaGrid>
            ) : (
              <EmptyState
                title="Мультики не нашлись"
                description="Попробуй поискать по другому названию."
              />
            )}
          </div>
        ) : featured ? (
          feed.data?.collections.map((row) => (
            <section key={row.id} className="kids-collection" aria-labelledby={row.id}>
              <h2 id={row.id} className="kids-row-title">
                {row.id === 'kids-mischief' && row.title.startsWith('План? ') ? (
                  <>
                    <span className="kids-crossed-word">План?</span>{' '}
                    <span className="kids-correction">{row.title.slice('План? '.length)}</span>
                  </>
                ) : (
                  <span className="kids-underlined-title">{row.title}</span>
                )}
              </h2>
              <RestorableContentRow scrollKey={row.id} className="kids-rail">
                {row.items.map(card)}
              </RestorableContentRow>
            </section>
          ))
        ) : feed.isPaused ? (
          <EmptyState title="Нет подключения к сети" />
        ) : feed.isError ? (
          <ErrorState title="Не удалось загрузить подборки" onRetry={() => void feed.refetch()} />
        ) : (
          <div className="kids-collection" aria-hidden="true">
            <Skeleton className="mb-4 h-9 w-48 rounded-control" />
            <div className="kids-rail overflow-hidden">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="aspect-2/3 rounded-card" />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
