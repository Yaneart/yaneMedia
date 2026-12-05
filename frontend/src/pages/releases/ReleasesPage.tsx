import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { mapMediaSummary, MediaCard, type MediaType } from '@/entities/media';
import type { MediaSummaryDto } from '@/entities/media/api/mediaSummaryDto';
import { useFavorites } from '@/features/favorite';
import { apiRequest } from '@/shared/api/apiClient';
import {
  Feedback,
  Button,
  EmptyState,
  ErrorState,
  FavoriteIcon,
  LoadingState,
  InfiniteScroll,
  MediaGrid,
  YaneMark,
  MoviesIcon,
  SeriesIcon,
  AnimeIcon,
  type IconProps,
} from '@/shared';
import { useEffect, useMemo, type ComponentType } from 'react';
import { ReleasePosterOverlay } from './ReleasePosterOverlay';
import { formatReleaseDate, groupScheduleByDay } from './releasePresentation';

type ReleaseDto = MediaSummaryDto & {
  releaseDate?: string;
  nextEpisodeAt?: string;
  seasonNumber?: number;
};
type ReleasePage = { items: ReleaseDto[]; hasMore: boolean; partial: boolean };
const categories: { value: MediaType; label: string; icon: ComponentType<IconProps> }[] = [
  { value: 'movie', label: 'Фильмы', icon: MoviesIcon },
  { value: 'series', label: 'Сериалы', icon: SeriesIcon },
  { value: 'anime', label: 'Аниме', icon: AnimeIcon },
];
const scheduleCategories = categories.filter(({ value }) => value !== 'movie');

export function ReleasesPage({ schedule = false }: { schedule?: boolean }) {
  const [params, setParams] = useSearchParams();
  const visibleCategories = schedule ? scheduleCategories : categories;
  const type =
    visibleCategories.find((category) => category.value === params.get('type'))?.value ??
    (schedule ? 'series' : 'movie');
  const period = schedule
    ? 'schedule'
    : params.get('period') === 'upcoming'
      ? 'upcoming'
      : 'recent';
  const heading = schedule ? 'Расписание' : 'Новинки';
  const listName = schedule ? 'расписание' : 'новинки';
  const favoritesOnly = schedule && params.get('favorites') === '1';
  const favorites = useFavorites();
  const favoriteRefs = favoritesOnly ? favorites.favoriteMediaRefs : null;
  const shouldScanSchedule =
    favoritesOnly && favorites.status === 'ready' && favorites.favoriteMediaRefs.size > 0;
  const query = useInfiniteQuery({
    queryKey: ['releases', type, period],
    enabled: !favoritesOnly || shouldScanSchedule,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      apiRequest<ReleasePage>(`/media/releases?type=${type}&period=${period}&page=${pageParam}`, {
        signal,
      }),
    getNextPageParam: (last, _pages, page) => (last.hasMore ? page + 1 : undefined),
    staleTime: 5 * 60_000,
  });
  const pages = query.data?.pages;
  const items = useMemo(() => {
    const allItems = [
      ...new Map(
        pages?.flatMap((page) => page.items.map((item) => [item.mediaRef, item])),
      ).values(),
    ];
    return favoriteRefs ? allItems.filter((item) => favoriteRefs.has(item.mediaRef)) : allItems;
  }, [pages, favoriteRefs]);
  const days = useMemo(() => (schedule ? groupScheduleByDay(items) : []), [items, schedule]);
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, isPaused } = query;
  const pageCount = pages?.length;

  // A page with no matches may leave the scroll sentinel out of reach.
  useEffect(() => {
    if (shouldScanSchedule && hasNextPage && !isFetching && !isPaused && !isFetchNextPageError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [
    shouldScanSchedule,
    hasNextPage,
    isFetching,
    isPaused,
    isFetchNextPageError,
    fetchNextPage,
    pageCount,
  ]);

  const update = (nextType: MediaType, nextPeriod: string) =>
    setParams(
      schedule
        ? { type: nextType, ...(favoritesOnly && { favorites: '1' }) }
        : { type: nextType, period: nextPeriod },
    );
  const toggleFavoritesFilter = () => {
    const next = new URLSearchParams(params);
    if (favoritesOnly) next.delete('favorites');
    else next.set('favorites', '1');
    setParams(next);
  };
  const hasRefreshError = query.isRefetchError && !isFetchNextPageError;
  const hasPartialSchedule = hasRefreshError || pages?.some((page) => page.partial);
  const showPagination =
    !favoritesOnly || isFetchNextPageError || (query.isFetchingNextPage && items.length > 0);
  const favoritesState =
    favoritesOnly &&
    (favorites.status === 'loading' ? (
      <LoadingState label="Загружаем избранное" />
    ) : favorites.status === 'error' ? (
      <ErrorState title="Не удалось загрузить избранное" onRetry={favorites.retry} />
    ) : favorites.favoriteMediaRefs.size === 0 ? (
      <EmptyState
        title="В избранном пока ничего нет"
        description="Добавьте сериалы или аниме в избранное, чтобы увидеть даты их выхода."
      />
    ) : null);
  const renderCard = (item: ReleaseDto) => (
    <MediaCard
      key={item.mediaRef}
      media={mapMediaSummary(item)}
      metadataLabel={
        item.seasonNumber && item.seasonNumber > 1 ? `${item.seasonNumber} сезон` : undefined
      }
      isFavorite={favorites.isFavorite(item.mediaRef)}
      favoriteDisabled={
        !favorites.canUpdateFavorites || favorites.isFavoriteUpdating(item.mediaRef)
      }
      onFavoriteChange={() => favorites.toggleFavorite(item.mediaRef)}
      posterOverlay={
        period === 'schedule' && !item.nextEpisodeAt ? (
          <ReleasePosterOverlay kind="premiere" />
        ) : period === 'upcoming' ? (
          <ReleasePosterOverlay date={item.releaseDate} />
        ) : undefined
      }
    />
  );

  return (
    <section>
      <header className="relative isolate overflow-hidden pt-2 sm:pt-5">
        <YaneMark className="pointer-events-none absolute -top-14 -right-8 -z-10 size-72 -rotate-12 text-watermark opacity-[0.07] sm:right-8 sm:size-96" />
        <div className="max-w-2xl py-4 sm:py-6">
          {!schedule && (
            <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.22em] text-accent-text uppercase">
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />В центре
              внимания
            </p>
          )}
          <h1
            data-page-heading
            tabIndex={-1}
            className="mt-3 text-4xl font-semibold tracking-tight text-text-primary sm:text-5xl"
          >
            {heading}
            <span className="text-accent-text">.</span>
          </h1>
          <p className="mt-3 max-w-lg text-body leading-relaxed text-text-secondary sm:text-lg">
            {schedule
              ? 'Даты выхода ближайших серий и премьер аниме.'
              : 'Свежие истории, любимые продолжения и премьеры, которых стоит ждать.'}
          </p>
        </div>
        <div
          className={`mt-4 flex border-b border-context-border sm:mt-6 sm:items-end sm:justify-between sm:gap-6 ${schedule ? 'flex-wrap items-center justify-between gap-x-4 gap-y-1' : 'flex-col gap-4 sm:flex-row'}`}
        >
          <div role="group" aria-label="Категория" className="flex gap-5 sm:gap-8">
            {visibleCategories.map(({ value, label, icon: Icon }) => (
              <Button
                key={value}
                variant="bare"
                size="custom"
                aria-pressed={type === value}
                onClick={() => update(value, period)}
                className={`relative min-h-12 rounded-none px-0 pb-3 text-sm sm:text-base ${type === value ? 'text-text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-action' : 'text-text-secondary hover:text-text-primary'}`}
              >
                <Icon aria-hidden="true" className="size-4 sm:size-5" />
                {label}
              </Button>
            ))}
          </div>
          {schedule ? (
            <Button
              variant={favoritesOnly ? 'primary' : 'secondary'}
              size="custom"
              aria-pressed={favoritesOnly}
              onClick={toggleFavoritesFilter}
              className="mb-2 min-h-10 rounded-full px-3 text-caption sm:px-4"
            >
              <FavoriteIcon aria-hidden="true" className="size-4" />
              Из избранного
            </Button>
          ) : (
            <div
              role="group"
              aria-label="Период выхода"
              className="mb-3 flex w-fit rounded-full border border-context-border bg-surface-elevated p-1"
            >
              {[
                { value: 'recent', label: 'Сейчас' },
                { value: 'upcoming', label: 'Скоро' },
              ].map((option) => (
                <Button
                  key={option.value}
                  variant="bare"
                  size="custom"
                  aria-pressed={period === option.value}
                  onClick={() => update(type, option.value)}
                  className={`min-h-9 rounded-full px-5 text-caption ${period === option.value ? 'bg-action text-action-text shadow-sm' : 'text-text-secondary hover:text-text-primary'}`}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      </header>
      <div className="mt-6 sm:mt-8" aria-busy={query.isFetching && !query.isFetchingNextPage}>
        {favoritesState ? (
          favoritesState
        ) : !query.data ? (
          query.isError ? (
            <ErrorState
              title={`Не удалось загрузить ${listName}`}
              onRetry={() => void query.refetch()}
            />
          ) : query.isPaused ? (
            <EmptyState
              title="Нет подключения к сети"
              description={`Загрузим ${listName}, когда соединение восстановится.`}
            />
          ) : (
            <LoadingState label={`Загружаем ${listName}`} />
          )
        ) : (
          <>
            {hasPartialSchedule && (
              <Feedback
                tone={hasRefreshError ? 'error' : 'info'}
                className="mb-5"
                actions={
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={query.isFetching || query.isPaused}
                    onClick={() => void query.refetch()}
                  >
                    {hasRefreshError ? 'Повторить' : 'Обновить'}
                  </Button>
                }
              >
                {hasRefreshError
                  ? 'Не удалось обновить список. Показана сохранённая версия.'
                  : schedule
                    ? 'Часть дат выхода временно недоступна.'
                    : 'Часть данных о релизах временно недоступна.'}
              </Feedback>
            )}
            {!items.length && favoritesOnly ? (
              isFetchNextPageError ? null : hasNextPage ? (
                isPaused ? (
                  <EmptyState
                    title="Нет подключения к сети"
                    description="Продолжим поиск в расписании, когда соединение восстановится."
                  />
                ) : (
                  <LoadingState label="Ищем избранное в расписании" />
                )
              ) : (
                <EmptyState
                  title="В расписании нет дат выхода для избранного"
                  description={
                    hasPartialSchedule
                      ? 'Часть расписания недоступна. Совпадения могут появиться после обновления.'
                      : 'Здесь появятся даты выхода сохранённых произведений, когда они будут в расписании.'
                  }
                />
              )
            ) : !items.length ? (
              <EmptyState
                title={schedule ? 'Пока нет дат выхода' : 'Пока ничего нового'}
                description={
                  schedule
                    ? 'Загляните позже, когда расписание обновится.'
                    : query.hasNextPage
                      ? 'В этой части подборки нет релизов с русским названием. Посмотрите дальше.'
                      : 'Загляните чуть позже — новые истории уже на подходе.'
                }
              />
            ) : schedule ? (
              <div key={type} className="space-y-8 sm:space-y-10">
                {days.map(({ day, items: dayItems }) => (
                  <section key={day} aria-labelledby={`schedule-day-${day}`}>
                    <h2
                      id={`schedule-day-${day}`}
                      className="mb-4 border-b border-context-border pb-2 text-lg font-semibold text-text-primary sm:text-xl"
                    >
                      {day ? (
                        <time dateTime={day}>{formatReleaseDate(day)}</time>
                      ) : (
                        formatReleaseDate()
                      )}
                    </h2>
                    <MediaGrid virtualized>{dayItems.map(renderCard)}</MediaGrid>
                  </section>
                ))}
              </div>
            ) : (
              <MediaGrid key={`${type}:${period}`} virtualized>
                {items.map(renderCard)}
              </MediaGrid>
            )}
            {showPagination && (
              <InfiniteScroll key={`pagination:${type}:${period}`} query={query} className="mt-4" />
            )}
          </>
        )}
      </div>
    </section>
  );
}
