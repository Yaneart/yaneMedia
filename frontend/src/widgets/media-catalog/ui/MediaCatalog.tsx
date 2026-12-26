import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';

import {
  Feedback,
  Button,
  DownIcon,
  EmptyState,
  ErrorState,
  InfiniteScroll,
  LoadingState,
  MediaGrid,
  SearchInput,
  Select,
  YaneMark,
  YaneMarkField,
} from '@/shared';
import {
  maximumMediaSearchQueryLength,
  MediaCard,
  useMediaSearch,
  useMediaSearchDraft,
  type MediaType,
} from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { RestorableContentRow } from '@/features/scroll-restoration';
import {
  createCatalogSearchParams,
  ratingOptions,
  readCatalogSearchParams,
  type CatalogSearchFilters,
} from '../model/catalogSearchParams';
import { getCountryOptions } from '../model/countryOptions';
import { getGenreOptions } from '../model/genreOptions';
import { useMediaCatalog } from '../model/useMediaCatalog';
import { getYearOptions } from '../model/yearOptions';
import { MediaCatalogRowsSkeleton } from './MediaCatalogSkeleton';

export type MediaCatalogProps = {
  type: MediaType;
  title: string;
  filters?: ReactNode;
};

export function MediaCatalog({ type, title, filters }: MediaCatalogProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isFavorite, isFavoriteUpdating, toggleFavorite, canUpdateFavorites } = useFavorites();
  const filtersPanelId = useId();

  const urlFilters = useMemo(
    () => readCatalogSearchParams(searchParams, type),
    [searchParams, type],
  );
  const { searchValue, setSearchValue, normalizedSearchValue, isSearchDraftPending } =
    useMediaSearchDraft(urlFilters.query, (query) =>
      setSearchParams(createCatalogSearchParams({ ...urlFilters, query }), { replace: true }),
    );
  const [areMobileFiltersOpen, setAreMobileFiltersOpen] = useState(false);
  const {
    genre: selectedGenre,
    country: selectedCountry,
    year: selectedYear,
    minimumRating,
  } = urlFilters;

  useEffect(() => {
    const canonicalParams = createCatalogSearchParams(urlFilters);

    if (canonicalParams.toString() !== searchParams.toString()) {
      setSearchParams(canonicalParams, { replace: true });
    }
  }, [searchParams, setSearchParams, urlFilters]);

  const updateUrlFilters = (updates: Partial<CatalogSearchFilters>) => {
    setSearchParams(createCatalogSearchParams({ ...urlFilters, ...updates }));
  };

  const activeSelectFiltersCount = [
    selectedGenre,
    selectedCountry,
    selectedYear,
    minimumRating,
  ].filter((value) => value !== null).length;
  const isResultsMode = normalizedSearchValue.length > 0 || activeSelectFiltersCount > 0;
  const {
    items: searchItems,
    resultFilters,
    status: queryStatus,
    isPreviousResult: isPreviousQueryResult,
    isUpdating: isQueryUpdating,
    hasRefreshError: hasSearchRefreshError,
    pagination: searchPagination,
    retry: retrySearch,
  } = useMediaSearch(
    {
      query: urlFilters.query,
      type,
      genre: selectedGenre,
      country: selectedCountry,
      year: selectedYear,
      minimumRating,
    },
    0,
  );

  const searchStatus = isSearchDraftPending && queryStatus !== 'success' ? 'loading' : queryStatus;
  const {
    catalog,
    isError,
    hasRefreshError,
    isFetching,
    isPaused,
    pagination: catalogPagination,
    retry,
  } = useMediaCatalog(type, queryStatus === 'idle');

  const isPreviousResult = isPreviousQueryResult || isSearchDraftPending;
  const isSearchUpdating = isQueryUpdating || isSearchDraftPending;
  const catalogNotice = catalog
    ? isPaused
      ? 'Обновление ожидает подключения к сети. Показана сохранённая версия.'
      : isFetching
        ? 'Обновляем каталог…'
        : hasRefreshError
          ? 'Не удалось обновить каталог. Показана сохранённая версия.'
          : catalog.partial
            ? 'Часть каталога временно недоступна. Показаны доступные произведения.'
            : catalog.stale
              ? 'Показана сохранённая версия каталога. Данные могут обновиться позже.'
              : null
    : null;

  const searchNotice = hasSearchRefreshError
    ? 'Не удалось обновить результаты. Показана сохранённая выдача.'
    : isSearchUpdating && searchItems.length > 0 && resultFilters
      ? isPreviousResult
        ? 'Ищем новые результаты. Пока показана предыдущая выдача.'
        : 'Обновляем результаты поиска…'
      : null;

  const genreOptions = getGenreOptions(type);
  const selectedGenreLabel = genreOptions.find((option) => option.value === selectedGenre)?.label;

  const yearOptions = getYearOptions(type);

  const countryOptions = getCountryOptions(type);
  const selectedCountryLabel = countryOptions.find(
    (option) => option.value === selectedCountry,
  )?.label;
  const activeFilterLabels = [
    normalizedSearchValue ? `Поиск: «${normalizedSearchValue}»` : null,
    selectedGenreLabel,
    selectedCountryLabel,
    selectedYear?.toString(),
    minimumRating === null ? null : `Рейтинг ${minimumRating}+`,
  ].filter((label): label is string => label != null);
  const searchResultsAnnouncement =
    isResultsMode && !isSearchUpdating && !isPreviousResult
      ? searchStatus === 'success'
        ? `В разделе «${title}» показано результатов: ${searchItems.length}.`
        : searchStatus === 'empty'
          ? `В разделе «${title}» по выбранным условиям ничего не найдено.`
          : ''
      : '';

  const resetFilters = () => {
    // A committed query is cleared through the URL with the other filters.
    if (!urlFilters.query) setSearchValue('');
    setSearchParams({});
  };

  return (
    <section aria-busy={isResultsMode && (searchStatus === 'loading' || isSearchUpdating)}>
      <p role="status" aria-atomic="true" className="sr-only">
        {searchResultsAnnouncement}
      </p>

      <header
        className={[
          'relative isolate z-20 rounded-card border border-context-border',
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

        <div
          className={[
            'relative z-10 grid rounded-card border border-context-border/80 bg-surface/35',
            'px-3 py-3 sm:px-7 sm:py-7',
            'lg:grid-cols-[minmax(10rem,0.65fr)_minmax(0,1.35fr)]',
            'lg:items-center lg:gap-4 lg:px-10 lg:py-8 xl:gap-10 wide:media-search-columns',
          ].join(' ')}
        >
          <div className="relative">
            <p className="text-xs font-semibold tracking-[0.14em] text-accent-text uppercase sm:text-caption">
              Каталог yaneMedia
            </p>

            <h1
              data-page-heading
              tabIndex={-1}
              className="mt-1 text-2xl font-semibold tracking-tight text-text-primary sm:mt-2 sm:text-3xl"
            >
              {title}
            </h1>

            <p className="mt-1 max-w-md text-sm text-text-secondary sm:mt-2 sm:text-body">
              Поиск и подборки в этом разделе.
            </p>
          </div>

          <div className="relative mt-2.5 min-w-0 sm:mt-5 lg:mt-0">
            <SearchInput
              data-page-search
              aria-label={`Поиск: ${title}`}
              value={searchValue}
              maxLength={maximumMediaSearchQueryLength}
              placeholder="Поиск по каталогу"
              className="max-sm:text-base wide:min-h-12"
              onQueryChange={setSearchValue}
            />
            <Button
              variant="secondary"
              size="small"
              className="mt-2 w-full justify-between sm:hidden"
              aria-expanded={areMobileFiltersOpen}
              aria-controls={filtersPanelId}
              onClick={() => setAreMobileFiltersOpen((current) => !current)}
            >
              <span className="flex items-center gap-2">
                Фильтры
                {activeSelectFiltersCount > 0 && (
                  <span className="flex size-5 items-center justify-center rounded-full bg-action text-xs text-action-text">
                    {activeSelectFiltersCount}
                  </span>
                )}
              </span>
              <DownIcon
                aria-hidden="true"
                className={[
                  'size-4 transition-transform duration-200',
                  areMobileFiltersOpen ? 'rotate-180' : '',
                ].join(' ')}
              />
            </Button>

            <div
              id={filtersPanelId}
              className={[
                'mt-2 grid-cols-2 gap-2 sm:mt-3 sm:grid-cols-4 lg:max-xl:gap-1',
                'sm:[&>div>button]:min-h-9 sm:[&>div>button]:min-w-0',
                'sm:[&>div>button]:gap-1 sm:[&>div>button]:px-2',
                'lg:max-xl:[&>div>button]:gap-0.5 lg:max-xl:[&>div>button]:px-1 lg:max-xl:[&>div>button]:text-xs',
                areMobileFiltersOpen ? 'grid' : 'hidden sm:grid',
              ].join(' ')}
            >
              <Select
                aria-label="Жанр"
                value={selectedGenre}
                options={genreOptions}
                placeholder="Все жанры"
                onChange={(genre) => updateUrlFilters({ genre })}
              />
              <Select
                aria-label="Страна"
                value={selectedCountry}
                options={countryOptions}
                placeholder="Все страны"
                onChange={(country) => updateUrlFilters({ country })}
              />
              <Select
                aria-label="Год"
                value={selectedYear === null ? null : String(selectedYear)}
                options={yearOptions}
                placeholder="Все годы"
                onChange={(value) =>
                  updateUrlFilters({ year: value === null ? null : Number(value) })
                }
              />
              <Select
                aria-label="Минимальный рейтинг"
                value={minimumRating === null ? null : String(minimumRating)}
                options={ratingOptions}
                placeholder="Рейтинг"
                onChange={(value) =>
                  updateUrlFilters({ minimumRating: value === null ? null : Number(value) })
                }
              />
              {filters}
            </div>
          </div>
        </div>
      </header>

      {!isResultsMode && catalogNotice && (
        <Feedback
          tone={hasRefreshError ? 'error' : 'info'}
          className="mt-5"
          actions={
            <Button
              size="small"
              variant="secondary"
              disabled={isFetching || isPaused}
              onClick={retry}
            >
              {isFetching ? 'Обновляем…' : hasRefreshError ? 'Повторить' : 'Обновить'}
            </Button>
          }
        >
          {catalogNotice}
        </Feedback>
      )}

      {isResultsMode && (
        <div className="mt-4 mb-3 flex min-h-8 flex-wrap items-center justify-between gap-2 sm:mt-6 sm:mb-5 sm:gap-3">
          <p className="text-caption text-text-secondary">
            Показано: <span className="font-semibold text-text-primary">{searchItems.length}</span>
          </p>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {activeFilterLabels.map((label) => (
              <span
                key={label}
                className="max-w-full truncate rounded-full bg-watermark/10 px-3 py-1 text-caption text-text-secondary"
              >
                {label}
              </span>
            ))}
            <Button size="small" variant="ghost" onClick={resetFilters}>
              Сбросить
            </Button>
          </div>
        </div>
      )}

      {isResultsMode && searchNotice && (
        <Feedback
          tone={hasSearchRefreshError ? 'error' : 'info'}
          className="mb-5"
          actions={
            hasSearchRefreshError && (
              <Button size="small" variant="secondary" onClick={retrySearch}>
                Повторить
              </Button>
            )
          }
        >
          {searchNotice}
        </Feedback>
      )}

      {isResultsMode ? (
        searchStatus === 'idle' || searchStatus === 'loading' ? (
          <LoadingState label={`Ищем в разделе «${title}»`} />
        ) : searchStatus === 'paused' ? (
          <EmptyState
            title="Нет подключения к сети"
            description="Поиск начнётся, когда соединение восстановится."
            action={
              <Button variant="secondary" onClick={resetFilters}>
                Сбросить фильтры
              </Button>
            }
          />
        ) : searchStatus === 'error' ? (
          <ErrorState
            title="Не удалось выполнить поиск"
            description="Попробуйте изменить запрос или повторить немного позже."
            onRetry={retrySearch}
          />
        ) : searchItems.length > 0 ? (
          <div>
            <MediaGrid virtualized>
              {searchItems.map((item) => (
                <MediaCard
                  key={item.mediaRef}
                  media={item}
                  isFavorite={isFavorite(item.mediaRef)}
                  favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(item.mediaRef)}
                  onFavoriteChange={() => toggleFavorite(item.mediaRef)}
                />
              ))}
            </MediaGrid>

            <InfiniteScroll
              key={searchParams.toString()}
              query={searchPagination}
              disabled={isSearchUpdating || isPreviousResult}
              className="mt-4"
            />
          </div>
        ) : (
          <EmptyState
            title="Ничего не найдено"
            description="Попробуйте изменить запрос или выбранные фильтры."
            action={
              <Button variant="secondary" onClick={resetFilters}>
                Сбросить фильтры
              </Button>
            }
          />
        )
      ) : !catalog ? (
        isPaused ? (
          <EmptyState
            title="Нет подключения к сети"
            description="Загрузим каталог, когда соединение восстановится. Поиск по названию уже доступен."
            className="mt-6 min-h-[60vh]"
          />
        ) : isError ? (
          <ErrorState
            variant="page"
            eyebrow="Каталог yaneMedia"
            title={`Не удалось загрузить ${title.toLocaleLowerCase('ru')}`}
            description="Подборки недоступны, но вы можете воспользоваться поиском по названию."
            visualLabel="Каталог недоступен"
            retryLabel="Попробовать снова"
            onRetry={retry}
          />
        ) : (
          <div className="mt-5 sm:mt-8 md:mt-10">
            <MediaCatalogRowsSkeleton title={title} />
          </div>
        )
      ) : catalog.items.length === 0 ? (
        <EmptyState
          title="Каталог пока пуст"
          description={`В разделе «${title}» пока нет доступных произведений.`}
          action={
            <Button variant="secondary" disabled={isFetching || isPaused} onClick={retry}>
              Обновить каталог
            </Button>
          }
          className="min-h-[60vh]"
        />
      ) : (
        <div className="mt-5 space-y-10 sm:mt-8 md:mt-10">
          {catalog.collections.map((collection) => (
            <section key={collection.id} aria-labelledby={`collection-${collection.id}`}>
              <h2
                id={`collection-${collection.id}`}
                className="text-xl font-semibold tracking-tight text-text-primary sm:text-2xl"
              >
                {collection.title}
              </h2>

              <RestorableContentRow scrollKey={collection.id} className="mt-4">
                {collection.items.map((item) => (
                  <MediaCard
                    key={item.mediaRef}
                    media={item}
                    isFavorite={isFavorite(item.mediaRef)}
                    favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(item.mediaRef)}
                    onFavoriteChange={() => toggleFavorite(item.mediaRef)}
                  />
                ))}
              </RestorableContentRow>
            </section>
          ))}

          <InfiniteScroll
            key={type}
            query={catalogPagination}
            errorMessage="Не удалось загрузить следующие подборки."
          />
        </div>
      )}
    </section>
  );
}
