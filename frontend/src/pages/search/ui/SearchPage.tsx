import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';

import {
  MediaCard,
  normalizeMediaSearchQuery,
  useMediaSearch,
  useMediaSearchDraft,
} from '@/entities/media';
import { PeopleSearch } from './PeopleSearch';
import { SearchHeader } from './SearchHeader';
import { useFavorites } from '@/features/favorite';
import {
  Feedback,
  Button,
  EmptyState,
  ErrorState,
  InfiniteScroll,
  MediaGrid,
  MoviesIcon,
  ProfileIcon,
  LoadingState,
} from '@/shared';

function createSearchParams(query: string) {
  return new URLSearchParams(query ? { q: query } : undefined);
}

export function SearchPage() {
  const [params] = useSearchParams();
  const pageRef = useRef<HTMLDivElement>(null);
  const restoreTabFocus = useRef(false);
  const query = params.get('q') ?? '';
  const showPeople = params.get('tab') === 'people' || query.trimStart().startsWith('@');
  const navClass =
    'inline-flex flex-1 items-center justify-center gap-2 rounded-full text-sm font-semibold whitespace-nowrap text-text-secondary transition-colors hover:bg-watermark/10 hover:text-text-primary focus-visible:outline-2 focus-visible:outline-action motion-reduce:transition-none aria-[current=page]:bg-action aria-[current=page]:text-action-text sm:flex-none';

  useLayoutEffect(() => {
    if (!restoreTabFocus.current) return;
    restoreTabFocus.current = false;
    pageRef.current
      ?.querySelector<HTMLElement>('header nav:not([inert] *) a[aria-current="page"]')
      ?.focus({ preventScroll: true });
  }, [showPeople]);

  const renderTabs = (desktop: boolean) => {
    const linkClass = `${navClass} ${desktop ? 'min-h-8 px-3' : 'min-h-10 px-4'}`;
    return (
      <nav
        aria-label="Разделы поиска"
        className={`gap-1 rounded-full border border-context-border bg-surface-elevated ${
          desktop
            ? 'relative z-20 ml-auto hidden shrink-0 p-px lg:flex'
            : 'flex p-1 sm:w-fit lg:hidden'
        }`}
      >
        <Link
          to={showPeople ? '/search' : { search: query ? `?${createSearchParams(query)}` : '' }}
          aria-current={showPeople ? undefined : 'page'}
          className={linkClass}
          onClick={(event) => {
            if (desktop && showPeople && event.detail === 0) restoreTabFocus.current = true;
          }}
        >
          <MoviesIcon aria-hidden="true" className="size-4" />
          Каталог
        </Link>
        <Link
          to={showPeople ? { search: `?${params}` } : '?tab=people'}
          aria-current={showPeople ? 'page' : undefined}
          className={linkClass}
          onClick={(event) => {
            if (desktop && !showPeople && event.detail === 0) restoreTabFocus.current = true;
          }}
        >
          <ProfileIcon aria-hidden="true" className="size-4" />
          Люди
        </Link>
      </nav>
    );
  };

  const tabs = renderTabs(true);

  return (
    <div ref={pageRef} className="space-y-4">
      {renderTabs(false)}
      {showPeople ? <PeopleSearch tabs={tabs} /> : <MediaSearch tabs={tabs} />}
    </div>
  );
}

function MediaSearch({ tabs }: { tabs: ReactNode }) {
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

      <SearchHeader
        tabs={tabs}
        catalog={{
          value: searchValue,
          onSuggestion: startSearch,
          onQueryChange: (value) => {
            if (value.trimStart().startsWith('@')) {
              setSearchParams({ tab: 'people', q: value }, { replace: true });
            } else setSearchValue(value);
          },
        }}
      />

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
