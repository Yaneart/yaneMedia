import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { MediaCard, type MediaSummary } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { RestorableContentRow } from '@/features/scroll-restoration';
import {
  CloseIcon,
  EmptyState,
  ErrorState,
  LoadingState,
  MediaGrid,
  SearchIcon,
  Skeleton,
} from '@/shared';
import { kidsFeedQuery, kidsSearchQuery } from './kidsApi';
import { KidsHero } from './KidsHero';

export function KidsPage() {
  const [params, setParams] = useSearchParams();
  const title = (params.get('q') ?? '').slice(0, 100);
  const trimmed = title.trim();
  const searchTerm = trimmed.length >= 2 ? trimmed : '';
  const isSearching = Boolean(searchTerm);
  const [settledTerm, setSettledTerm] = useState(searchTerm);
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!isSearching) return;
    const frame = window.requestAnimationFrame(() => {
      const input = searchInput.current;
      if (!input || document.activeElement !== input) return;
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      if (bottom - input.getBoundingClientRect().bottom < 160) {
        input.scrollIntoView({
          block: 'start',
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth',
        });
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
  const measureRowsFirst = window.matchMedia('(width < 48rem)').matches;

  return (
    <div className="kids-page">
      {featured && <KidsHero featured={featured} />}
      {!featured && feed.isPending && !feed.isPaused && (
        <Skeleton className="kids-hero-placeholder home-hero-height" />
      )}
      <div className="kids-catalog kids-frame mx-auto px-page">
        <div className="kids-toolbar">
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
                setParams(value ? { q: value } : {}, {
                  replace: true,
                  preventScrollReset: true,
                  flushSync: true,
                });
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
          <section className="kids-results" aria-labelledby="kids-results-title">
            <h2 id="kids-results-title" className="kids-row-title">
              Результаты поиска
            </h2>
            {settledTerm !== searchTerm || (search.isPending && !search.isPaused) ? (
              <LoadingState label="Ищем мультики" />
            ) : search.isPaused ? (
              <EmptyState title="Нет подключения к сети" />
            ) : search.isError ? (
              <ErrorState title="Не удалось найти мультики" onRetry={() => void search.refetch()} />
            ) : search.data?.length ? (
              <div className="kids-catalog-enter">
                <MediaGrid virtualized>{search.data.map(card)}</MediaGrid>
              </div>
            ) : (
              <EmptyState
                title="Мультики не нашлись"
                description="Попробуй поискать по другому названию."
              />
            )}
          </section>
        ) : feed.data ? (
          feed.data.collections.map((row) => (
            <section
              key={row.id}
              className="kids-collection kids-catalog-enter"
              aria-labelledby={row.id}
            >
              <h2 id={row.id} className="kids-row-title">
                {row.id === 'kids-mischief' && row.title.startsWith('План? ') ? (
                  <>
                    <span className="kids-crossed-word">План?</span>{' '}
                    <span className="kids-correction">{row.title.slice('План? '.length)}</span>
                  </>
                ) : row.id === 'kids-animal-tales' ? (
                  <span className="kids-paw-title">{row.title}</span>
                ) : row.id === 'kids-magic' ? (
                  <span className="kids-magic-title">
                    {row.title} <span aria-hidden="true">✦</span>
                  </span>
                ) : (
                  <span className="kids-underlined-title">{row.title}</span>
                )}
              </h2>
              <RestorableContentRow
                scrollKey={row.id}
                variant="collection"
                measureBeforeRendering={measureRowsFirst}
                overscan={3}
                className="kids-rail"
              >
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
            <div className="kids-rail grid grid-cols-2 gap-4">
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
