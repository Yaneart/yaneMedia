import { MediaCard, type MediaSummary } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { useOpeningHistory } from '@/features/opening-history';
import {
  Feedback,
  Button,
  DeleteIcon,
  EmptyState,
  ErrorState,
  HistoryIcon,
  LoadingState,
  MediaGrid,
  SearchIcon,
} from '@/shared';
import {
  LibraryDataNotice,
  LibraryEmptyState,
  LibraryPageHeader,
  LibrarySearch,
  matchesLibraryQuery,
  useLibraryMedia,
} from '@/widgets/library-page';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

const openingDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const openingTimeFormatter = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
});

function HistoryUndoProgress({ expiresAt }: { expiresAt: number }) {
  const bar = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const animation = bar.current?.animate(
      [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
      { duration: Math.max(0, expiresAt - Date.now()), fill: 'forwards' },
    );
    return () => animation?.cancel();
  }, [expiresAt]);

  return (
    <span aria-hidden="true" className="absolute inset-x-4 bottom-0 h-0.5 motion-reduce:hidden">
      <span ref={bar} className="block h-full origin-left rounded-full bg-accent-text" />
    </span>
  );
}

function formatOpeningDate(openedAt: string) {
  const openedDate = new Date(openedAt);
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const openedDayStart = new Date(
    openedDate.getFullYear(),
    openedDate.getMonth(),
    openedDate.getDate(),
  );
  const dayDifference = Math.round(
    (todayStart.getTime() - openedDayStart.getTime()) / (24 * 60 * 60 * 1000),
  );
  const time = openingTimeFormatter.format(openedDate);

  if (dayDifference === 0) {
    return `Сегодня, ${time}`;
  }

  if (dayDifference === 1) {
    return `Вчера, ${time}`;
  }

  return openingDateFormatter.format(openedDate);
}

export function HistoryPage() {
  const [query, setQuery] = useState('');
  const [removalAnnouncement, setRemovalAnnouncement] = useState('');
  const navigate = useNavigate();
  const {
    openingHistoryEntries,
    status: historyStatus,
    storageMode,
    canManageHistory,
    hasSaveError,
    canUndoClearHistory,
    clearHistoryUndoExpiresAt,
    removeOpening,
    clearHistory,
    undoClearHistory,
    retry: retryHistory,
  } = useOpeningHistory();
  const { isFavorite, isFavoriteUpdating, toggleFavorite, canUpdateFavorites } = useFavorites();
  const { mediaByRequestedRef, isLoading, partial, hasError, hasRefreshError, retry } =
    useLibraryMedia(openingHistoryEntries.map((entry) => entry.mediaRef));
  const historyByCanonicalRef = new Map<
    string,
    { media: MediaSummary; openedAt: string; storedRefs: string[] }
  >();
  for (const entry of openingHistoryEntries) {
    const media = mediaByRequestedRef.get(entry.mediaRef);
    if (!media) continue;
    const existing = historyByCanonicalRef.get(media.mediaRef);
    if (!existing) {
      historyByCanonicalRef.set(media.mediaRef, {
        media,
        openedAt: entry.openedAt,
        storedRefs: [entry.mediaRef],
      });
      continue;
    }
    existing.storedRefs.push(entry.mediaRef);
    if (Date.parse(entry.openedAt) > Date.parse(existing.openedAt))
      existing.openedAt = entry.openedAt;
  }
  const historyMedia = [...historyByCanonicalRef.values()].sort(
    (left, right) => Date.parse(right.openedAt) - Date.parse(left.openedAt),
  );
  const visibleHistoryMedia = historyMedia.filter(({ media }) => matchesLibraryQuery(media, query));
  const hasStoredHistory = openingHistoryEntries.length > 0;
  const displayedHistoryCount =
    isLoading || (hasError && historyMedia.length === 0)
      ? openingHistoryEntries.length
      : historyMedia.length;
  const hasPartialHistory = partial || (hasError && historyMedia.length > 0);
  // An older entry can resolve to the same title and must be removed with it.
  const canRemoveOpening = canManageHistory && !isLoading;

  const handleRemoveOpening = (storedRefs: readonly string[], title: string) => {
    for (const mediaRef of storedRefs) removeOpening(mediaRef);
    setRemovalAnnouncement(`«${title}» удалено из истории.`);
  };

  return (
    <section aria-busy={historyStatus === 'loading'}>
      <LibraryPageHeader
        eyebrow="Недавняя активность"
        title="История"
        description="Недавно открытые фильмы, сериалы и аниме"
        icon={<HistoryIcon className="size-6" />}
        actions={
          hasStoredHistory ? (
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <p className="rounded-full bg-watermark/10 px-3 py-1.5 text-caption text-text-secondary">
                Открыто: {displayedHistoryCount}
              </p>
              {canManageHistory && (
                <Button variant="danger" onClick={clearHistory}>
                  Очистить
                </Button>
              )}
            </div>
          ) : undefined
        }
      />

      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {removalAnnouncement}
      </p>

      {canUndoClearHistory && (
        <div className="pointer-events-none fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-30 flex justify-center lg:right-4 lg:bottom-10 lg:left-64">
          <div className="pointer-events-auto relative max-w-full rounded-2xl shadow-overlay ring-1 ring-text-primary/10">
            <Feedback
              tone="success"
              className="w-fit max-w-full"
              actions={
                <Button
                  variant="bare"
                  size="custom"
                  className="min-h-8 text-sm text-accent-text hover:text-text-primary"
                  onClick={undoClearHistory}
                >
                  Отменить
                </Button>
              }
            >
              История очищена
            </Feedback>
            {clearHistoryUndoExpiresAt && (
              <HistoryUndoProgress expiresAt={clearHistoryUndoExpiresAt} />
            )}
          </div>
        </div>
      )}

      {historyMedia.length > 0 && (
        <LibrarySearch
          label="Поиск в истории"
          query={query}
          visibleCount={visibleHistoryMedia.length}
          totalCount={historyMedia.length}
          incomplete={isLoading || hasPartialHistory}
          onQueryChange={setQuery}
        />
      )}

      {hasSaveError && historyStatus === 'ready' && (
        <Feedback
          tone="error"
          className="mb-5"
          actions={
            <Button variant="subtle" onClick={retryHistory}>
              Повторить
            </Button>
          }
        >
          Не удалось сохранить изменения в истории просмотра.
        </Feedback>
      )}

      {historyMedia.length > 0 && (
        <LibraryDataNotice
          partial={hasPartialHistory}
          stale={false}
          refreshFailed={hasRefreshError}
          onRetry={retry}
        />
      )}

      {historyStatus === 'loading' ? (
        <LoadingState label="Загружаем историю" />
      ) : historyStatus === 'error' ? (
        <ErrorState
          title="Не удалось загрузить историю"
          description={
            storageMode === 'account'
              ? 'Серверные данные не заменены локальной копией. Проверьте соединение и повторите запрос.'
              : 'Не удалось определить состояние аккаунта. Проверьте соединение и повторите запрос.'
          }
          retryLabel="Повторить"
          onRetry={retryHistory}
        />
      ) : !hasStoredHistory ? (
        <LibraryEmptyState
          eyebrow="Первый шаг"
          title="История просмотров начнётся здесь"
          description="Открывайте страницы фильмов, сериалов и аниме — недавние произведения будут сохраняться автоматически."
          icon={<HistoryIcon className="size-7" />}
          action={
            <Button onClick={() => navigate('/search')}>
              <SearchIcon className="size-4" />
              Найти что посмотреть
            </Button>
          }
        />
      ) : isLoading && visibleHistoryMedia.length === 0 ? (
        <LoadingState label="Загружаем историю" />
      ) : hasError && historyMedia.length === 0 ? (
        <ErrorState
          title="Не удалось загрузить историю"
          description={
            storageMode === 'account'
              ? 'История сохранена в аккаунте. Попробуйте загрузить сведения о произведениях ещё раз.'
              : 'Локальная история осталась на этом устройстве. Попробуйте загрузить её ещё раз.'
          }
          retryLabel="Повторить"
          onRetry={retry}
        />
      ) : visibleHistoryMedia.length > 0 ? (
        <MediaGrid virtualized>
          {visibleHistoryMedia.map(({ media, openedAt, storedRefs }) => (
            <div key={media.mediaRef} className="min-w-0">
              <MediaCard
                media={media}
                isFavorite={isFavorite(media.mediaRef)}
                favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(media.mediaRef)}
                onFavoriteChange={() => toggleFavorite(media.mediaRef)}
              />

              <div className="mt-1 flex min-h-9 items-center justify-between gap-2">
                <p className="min-w-0 truncate text-caption text-text-secondary">
                  {formatOpeningDate(openedAt)}
                </p>
                {canManageHistory && (
                  <Button
                    variant="danger"
                    size="custom"
                    className="min-h-11 shrink-0 px-2 text-sm"
                    disabled={!canRemoveOpening}
                    aria-label={`Удалить «${media.title}» из истории`}
                    onClick={() => handleRemoveOpening(storedRefs, media.title)}
                  >
                    <DeleteIcon aria-hidden="true" className="size-4" />
                    <span className="hidden sm:inline">Удалить</span>
                  </Button>
                )}
              </div>
            </div>
          ))}
        </MediaGrid>
      ) : historyMedia.length > 0 ? (
        <EmptyState
          title={hasPartialHistory ? 'Совпадений нет' : 'В истории ничего не найдено'}
          description={
            hasPartialHistory
              ? `Среди загруженных записей нет совпадений по запросу «${query.trim()}».`
              : `По запросу «${query.trim()}» совпадений нет.`
          }
          action={
            <Button variant="subtle" onClick={() => setQuery('')}>
              Сбросить поиск
            </Button>
          }
          className="min-h-64 rounded-card bg-surface-elevated"
        />
      ) : (
        <LibraryEmptyState
          eyebrow="История сохранена"
          title="Произведения пока недоступны"
          description="Карточки появятся, когда сведения о произведениях станут доступны."
          icon={<HistoryIcon className="size-7" />}
        />
      )}
    </section>
  );
}
