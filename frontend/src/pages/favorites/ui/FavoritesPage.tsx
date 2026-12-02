import { MediaCard, type MediaSummary } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import {
  Button,
  EmptyState,
  ErrorState,
  FavoriteIcon,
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
import { useState } from 'react';
import { useNavigate } from 'react-router';

export function FavoritesPage() {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const {
    favoriteMediaRefs,
    status: favoritesStatus,
    storageMode,
    canUpdateFavorites,
    hasSyncError,
    isFavorite,
    isFavoriteUpdating,
    toggleFavorite,
    retry: retryFavorites,
  } = useFavorites();
  const mediaRefs = Array.from(favoriteMediaRefs);
  const { mediaByRequestedRef, isLoading, partial, stale, hasError, hasRefreshError, retry } =
    useLibraryMedia(mediaRefs);
  const mediaByCanonicalRef = new Map<string, MediaSummary>();
  for (const mediaRef of mediaRefs) {
    const media = mediaByRequestedRef.get(mediaRef);
    if (media && !mediaByCanonicalRef.has(media.mediaRef)) {
      mediaByCanonicalRef.set(media.mediaRef, media);
    }
  }
  const favoriteMedia = [...mediaByCanonicalRef.values()];
  const visibleFavoriteMedia = favoriteMedia.filter((media) => matchesLibraryQuery(media, query));
  const hasStoredFavorites = favoriteMediaRefs.size > 0;
  const hasPartialFavorites = partial || (hasError && favoriteMedia.length > 0);

  return (
    <section aria-busy={favoritesStatus === 'loading'}>
      <LibraryPageHeader
        eyebrow="Личная медиатека"
        title="Избранное"
        description="Сохранённые фильмы, сериалы и аниме"
        icon={<FavoriteIcon className="size-6" />}
        actions={
          favoriteMedia.length > 0 ? (
            <p className="w-fit shrink-0 rounded-full bg-watermark/10 px-3 py-1.5 text-caption text-text-secondary">
              Сохранено: {isLoading ? favoriteMediaRefs.size : favoriteMedia.length}
            </p>
          ) : undefined
        }
      />

      {storageMode !== 'unavailable' && <LibraryStorageNotice mode={storageMode} />}

      {favoriteMedia.length > 0 && (
        <LibrarySearch
          label="Поиск в избранном"
          query={query}
          visibleCount={visibleFavoriteMedia.length}
          totalCount={favoriteMedia.length}
          incomplete={isLoading || hasPartialFavorites}
          onQueryChange={setQuery}
        />
      )}

      <LibraryDataNotice
        partial={hasPartialFavorites}
        stale={stale}
        refreshFailed={hasRefreshError}
        onRetry={retry}
      />

      {hasSyncError && (
        <LibraryDataNotice partial={false} stale={false} refreshFailed onRetry={retryFavorites} />
      )}

      {favoritesStatus === 'loading' ? (
        <LoadingState label="Загружаем избранное" />
      ) : favoritesStatus === 'error' ? (
        <ErrorState
          title="Не удалось загрузить избранное"
          description={
            storageMode === 'account'
              ? 'Серверные данные не заменены локальной копией. Проверьте соединение и повторите запрос.'
              : 'Не удалось определить состояние аккаунта. Проверьте соединение и повторите запрос.'
          }
          retryLabel="Повторить"
          onRetry={retryFavorites}
        />
      ) : !hasStoredFavorites ? (
        <LibraryEmptyState
          eyebrow="Коллекция ждёт"
          title="Здесь появятся ваши любимые истории"
          description="Добавляйте произведения из каталогов или со страницы просмотра — всё выбранное будет собрано в одном месте."
          icon={<FavoriteIcon className="size-7" />}
          action={
            <Button className="rounded-pill" onClick={() => navigate('/search')}>
              <SearchIcon className="size-4" />
              Найти что посмотреть
            </Button>
          }
        />
      ) : isLoading && visibleFavoriteMedia.length === 0 ? (
        <LoadingState label="Загружаем избранное" />
      ) : hasError && favoriteMedia.length === 0 ? (
        <ErrorState
          title="Не удалось загрузить избранное"
          description={
            storageMode === 'account'
              ? 'Список сохранён в аккаунте. Попробуйте загрузить сведения о произведениях ещё раз.'
              : 'Сохранённые ссылки остались на этом устройстве. Попробуйте загрузить их ещё раз.'
          }
          retryLabel="Повторить"
          onRetry={retry}
        />
      ) : visibleFavoriteMedia.length > 0 ? (
        <MediaGrid virtualized>
          {visibleFavoriteMedia.map((media) => (
            <MediaCard
              key={media.mediaRef}
              media={media}
              isFavorite={isFavorite(media.mediaRef)}
              favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(media.mediaRef)}
              onFavoriteChange={() => toggleFavorite(media.mediaRef)}
            />
          ))}
        </MediaGrid>
      ) : favoriteMedia.length > 0 ? (
        <EmptyState
          title={hasPartialFavorites ? 'Совпадений нет' : 'В избранном ничего не найдено'}
          description={
            hasPartialFavorites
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
          eyebrow="Коллекция сохранена"
          title="Произведения пока недоступны"
          description="Сохранённые ссылки не потеряны. Попробуйте обновить данные немного позже."
          icon={<FavoriteIcon className="size-7" />}
          action={
            <Button className="rounded-pill" variant="secondary" onClick={retry}>
              Обновить
            </Button>
          }
        />
      )}
      {favoritesStatus === 'ready' && isLoading && visibleFavoriteMedia.length > 0 && (
        <p role="status" className="mt-4 text-center text-caption text-text-secondary">
          Загружаем остальные записи…
        </p>
      )}
    </section>
  );
}
