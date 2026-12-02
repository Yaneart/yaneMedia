import { MediaCard, type MediaSummary } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { useOpeningHistory } from '@/features/opening-history';
import {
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
  LibraryStorageNotice,
  matchesLibraryQuery,
  useLibraryMedia,
} from '@/widgets/library-page';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

const openingDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const openingTimeFormatter = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
});

function HistoryUndoCountdown({ expiresAt }: { expiresAt: number }) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(1, Math.ceil((expiresAt - Date.now()) / 1_000)),
  );

  useEffect(() => {
    const updateCountdown = () => {
      setSecondsLeft(Math.max(1, Math.ceil((expiresAt - Date.now()) / 1_000)));
    };

    updateCountdown();
    const intervalId = window.setInterval(updateCountdown, 100);

    return () => window.clearInterval(intervalId);
  }, [expiresAt]);

  return (
    <span
      aria-hidden="true"
      className="inline-grid size-7 shrink-0 place-items-center rounded-full border border-action/40 bg-action/10 text-xs font-semibold tabular-nums text-action"
    >
      {secondsLeft}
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
    hasSyncError,
    canUndoClearHistory,
    clearHistoryUndoExpiresAt,
    removeOpening,
    clearHistory,
    undoClearHistory,
    retry: retryHistory,
  } = useOpeningHistory();
  const { isFavorite, isFavoriteUpdating, toggleFavorite, canUpdateFavorites } = useFavorites();
  const { mediaByRequestedRef, isLoading, partial, stale, hasError, hasRefreshError, retry } =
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
                <Button size="small" variant="secondary" onClick={clearHistory}>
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

      {storageMode !== 'unavailable' && (
        <LibraryStorageNotice mode={storageMode} resource="history" />
      )}

      {canUndoClearHistory && (
        <div
          role="status"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-context-border bg-surface-elevated px-4 py-3"
        >
          <p className="text-caption text-text-secondary">История очищена.</p>
          <div className="flex items-center gap-2">
            {clearHistoryUndoExpiresAt && (
              <HistoryUndoCountdown expiresAt={clearHistoryUndoExpiresAt} />
            )}
            <Button size="small" variant="secondary" onClick={undoClearHistory}>
              Отменить
            </Button>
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

      <LibraryDataNotice
        partial={hasPartialHistory}
        stale={stale}
        refreshFailed={hasRefreshError}
        onRetry={retry}
      />

      {hasSyncError && (
        <LibraryDataNotice partial={false} stale={false} refreshFailed onRetry={retryHistory} />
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
            <Button className="rounded-pill" onClick={() => navigate('/search')}>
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
                    size="small"
                    variant="ghost"
                    className="min-h-8 shrink-0 px-2 text-text-secondary"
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
            <Button variant="secondary" onClick={() => setQuery('')}>
              Сбросить поиск
            </Button>
          }
          className="min-h-64 rounded-card bg-surface-elevated"
        />
      ) : (
        <LibraryEmptyState
          eyebrow="История сохранена"
          title="Произведения пока недоступны"
          description="Сохранённые ссылки не потеряны. Попробуйте обновить данные немного позже."
          icon={<HistoryIcon className="size-7" />}
          action={
            <Button className="rounded-pill" variant="secondary" onClick={retry}>
              Обновить
            </Button>
          }
        />
      )}
      {historyStatus === 'ready' && isLoading && visibleHistoryMedia.length > 0 && (
        <p role="status" className="mt-4 text-center text-caption text-text-secondary">
          Загружаем остальные записи…
        </p>
      )}
    </section>
  );
}
