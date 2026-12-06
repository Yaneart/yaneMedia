import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';

import {
  maximumMediaSearchQueryLength,
  MediaCard,
  normalizeMediaSearchQuery,
  useMediaSearch,
  useMediaSearchDraft,
} from '@/entities/media';
import { PeopleSearch } from './PeopleSearch';
import { useFavorites } from '@/features/favorite';
import {
  Feedback,
  Button,
  EmptyState,
  ErrorState,
  InfiniteScroll,
  MediaGrid,
  SearchInput,
  LoadingState,
  YaneMark,
  YaneMarkField,
} from '@/shared';

const searchSuggestions = ['Дюна', 'Игра престолов', 'Фрирен'] as const;

function createSearchParams(query: string) {
  return new URLSearchParams(query ? { q: query } : undefined);
}

export function SearchPage() {
  const [params] = useSearchParams();
  const query = params.get('q') ?? '';
  const showPeople = params.get('tab') === 'people' || query.trimStart().startsWith('@');
  const navClass =
    'inline-flex min-h-11 items-center rounded-control px-4 text-sm font-semibold hover:bg-watermark/15 aria-[current=page]:bg-watermark/20 aria-[current=page]:text-accent-text';

  return (
    <div className="space-y-4">
      <nav aria-label="Разделы поиска" className="flex flex-wrap gap-1">
        <Link
          to={showPeople ? '/search' : { search: query ? `?${createSearchParams(query)}` : '' }}
          aria-current={showPeople ? undefined : 'page'}
          className={navClass}
        >
          Каталог
        </Link>
        <Link
          to={showPeople ? { search: `?${params}` } : '?tab=people'}
          aria-current={showPeople ? 'page' : undefined}
          className={navClass}
        >
          Люди
        </Link>
      </nav>
      {showPeople ? <PeopleSearch /> : <MediaSearch />}
    </div>
  );
}

function MediaSearch() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isFavorite, isFavoriteUpdating, toggleFavorite, canUpdateFavorites } = useFavorites();

  const urlQuery = normalizeMediaSearchQuery(searchParams.get('q'));
  const { searchValue, setSearchValue, normalizedSearchValue, isSearchDraftPending } =
    useMediaSearchDraft(urlQuery, (query) =>
      setSearchParams(createSearchParams(query), { replace: true }),
    );
  const {
    items: results,
    resultFilters,
    status: searchStatus,
    isPreviousResult: isPreviousQueryResult,
    isUpdating: isQueryUpdating,
    hasRefreshError,
    pagination,
    retry,
  } = useMediaSearch({ query: urlQuery }, 0);

  useEffect(() => {
    const canonicalParams = createSearchParams(urlQuery);

    if (canonicalParams.toString() !== searchParams.toString()) {
      setSearchParams(canonicalParams, { replace: true });
    }
  }, [searchParams, setSearchParams, urlQuery]);

  const startSearch = (searchQuery: string) => {
    setSearchValue(searchQuery);
    setSearchParams(createSearchParams(searchQuery));
  };

  const hasSearchQuery = Boolean(normalizedSearchValue);
  const displayedQuery = resultFilters?.query ?? urlQuery;
  const isPreviousResult = isPreviousQueryResult || isSearchDraftPending;
  const isUpdating = hasSearchQuery && (isQueryUpdating || isSearchDraftPending);
  const status = !hasSearchQuery
    ? 'idle'
    : isSearchDraftPending && searchStatus !== 'success'
      ? 'loading'
      : searchStatus;
  const searchNotice =
    status === 'idle' || status === 'loading'
      ? null
      : isUpdating && resultFilters
        ? isPreviousResult
          ? `Ищем «${normalizedSearchValue}». Пока показаны результаты по запросу «${displayedQuery}».`
          : 'Обновляем результаты поиска…'
        : hasRefreshError
          ? 'Не удалось обновить результаты. Показана сохранённая выдача.'
          : null;
  const searchResultsAnnouncement =
    !isUpdating && !isPreviousResult
      ? status === 'success'
        ? `По запросу «${displayedQuery}» найдено результатов: ${results.length}.`
        : status === 'empty'
          ? `По запросу «${displayedQuery}» ничего не найдено.`
          : ''
      : '';

  return (
    <section className="space-y-4 sm:space-y-6" aria-busy={status === 'loading' || isUpdating}>
      <p role="status" aria-atomic="true" className="sr-only">
        {searchResultsAnnouncement}
      </p>

      <header
        className={[
          '@container/search-header relative isolate overflow-hidden rounded-card border border-context-border',
          'bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-1.5 shadow-surface sm:p-3',
        ].join(' ')}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <YaneMarkField />
          <YaneMark className="absolute -top-20 -right-12 hidden size-80 rotate-12 text-watermark opacity-watermark sm:block" />
        </div>

        <div className="search-page-header-layout relative z-10 rounded-card border border-context-border/80 bg-surface/35">
          <div className="relative">
            <p className="text-xs font-semibold tracking-[0.14em] text-accent-text uppercase sm:text-caption">
              Поиск по каталогу
            </p>

            <h1
              data-page-heading
              tabIndex={-1}
              className="mt-1 text-2xl font-semibold tracking-tight text-text-primary sm:mt-2 sm:text-3xl"
            >
              Что будем смотреть?
            </h1>

            <p className="mt-1 max-w-md text-sm text-text-secondary sm:mt-2 sm:text-body">
              Фильмы, сериалы и аниме — в одном поиске.
            </p>
          </div>

          <div className="min-w-0">
            <SearchInput
              data-page-search
              aria-label="Название произведения"
              value={searchValue}
              maxLength={maximumMediaSearchQueryLength}
              placeholder="Введите название"
              className="max-sm:text-base wide:min-h-12"
              onQueryChange={(value) => {
                if (value.trimStart().startsWith('@')) {
                  setSearchParams({ tab: 'people', q: value }, { replace: true });
                } else setSearchValue(value);
              }}
            />

            <div className="mt-2 flex flex-wrap items-center gap-1 sm:mt-3 sm:gap-2">
              <span className="text-xs text-text-secondary sm:text-caption">Попробуйте:</span>

              <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                {searchSuggestions.map((suggestion) => (
                  <Button
                    key={suggestion}
                    variant="ghost"
                    size="small"
                    className="rounded-full bg-watermark/10 whitespace-nowrap text-text-primary hover:bg-watermark/20 max-sm:px-1.5 max-sm:text-xs"
                    onClick={() => startSearch(suggestion)}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </header>

      {status === 'loading' && <LoadingState label={`Поиск: ${normalizedSearchValue}`} />}

      {status === 'paused' && (
        <EmptyState
          title="Нет подключения к сети"
          description="Поиск начнётся, когда соединение восстановится."
          className="min-h-64 rounded-card bg-surface-elevated"
        />
      )}

      {status === 'error' && (
        <ErrorState
          variant="section"
          title="Не удалось выполнить поиск"
          description="Проверьте подключение и попробуйте ещё раз."
          onRetry={retry}
          visualLabel="Поиск недоступен"
          className="min-h-64 rounded-card bg-surface-elevated"
        />
      )}

      {searchNotice && (
        <Feedback
          tone={hasRefreshError && !isUpdating ? 'error' : 'info'}
          actions={
            hasRefreshError &&
            !isUpdating && (
              <Button size="small" variant="secondary" onClick={retry}>
                Повторить
              </Button>
            )
          }
        >
          {searchNotice}
        </Feedback>
      )}

      {status === 'empty' && (
        <EmptyState
          title="Ничего не найдено"
          description={`По запросу «${displayedQuery}» результатов нет.`}
          className="min-h-64 rounded-card bg-surface-elevated"
        />
      )}

      {status === 'success' && results.length > 0 && (
        <div>
          <div className="mb-3 flex items-center justify-between gap-2 sm:mb-5 sm:items-end sm:gap-3">
            <div>
              <p className="text-xs font-semibold tracking-wide text-accent-text uppercase sm:text-caption">
                Результаты поиска
              </p>

              <h2 className="sr-only sm:not-sr-only sm:mt-1 sm:text-heading sm:text-text-primary">
                «{displayedQuery}»
              </h2>
            </div>

            <p className="w-fit rounded-full bg-watermark/10 px-2 py-1 text-xs text-text-secondary sm:px-3 sm:py-1.5 sm:text-caption">
              Найдено: {results.length}
            </p>
          </div>

          <MediaGrid virtualized>
            {results.map((media) => (
              <MediaCard
                key={media.mediaRef}
                media={media}
                isFavorite={isFavorite(media.mediaRef)}
                favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(media.mediaRef)}
                onFavoriteChange={() => toggleFavorite(media.mediaRef)}
              />
            ))}
          </MediaGrid>

          <InfiniteScroll
            key={urlQuery}
            query={pagination}
            disabled={isPreviousResult}
            className="mt-4"
          />
        </div>
      )}
    </section>
  );
}
