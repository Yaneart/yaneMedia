import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMediaSearch, type MediaSummary } from '@/entities/media';
import { useFriendsKey, type Person } from '@/features/friends/useFriends';
import { actionLink, Button, Feedback, SearchInput } from '@/shared';
import { apiRequest } from '@/shared/api';
import { useLibraryMedia } from '@/widgets/library-page';

export function SharedWatchlist({ peer }: { peer: Person }) {
  const [query, setQuery] = useState('');
  const search = useMediaSearch({ query });
  const client = useQueryClient();
  const queryKey = [...useFriendsKey(), 'watchlist', peer.userId];
  const path = '/rooms/watchlist/' + peer.userId;
  const list = useQuery({
    queryKey,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => apiRequest<string[]>(path, { credentials: 'include', signal }),
  });
  const refs = list.isError ? [] : (list.data ?? []);
  const library = useLibraryMedia(refs);
  const change = useMutation({
    mutationFn: (body: { action: 'add' | 'remove'; mediaRef: string }) =>
      apiRequest<string[]>(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body: JSON.stringify(body),
      }),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });

  function row(ref: string, media?: MediaSummary, result = false) {
    const added = refs.includes(ref);
    return (
      <li
        key={ref}
        className="flex flex-wrap items-center gap-2 rounded-control bg-surface-elevated p-3"
      >
        <div className="min-w-32 flex-1 wrap-anywhere">
          {media ? (
            <>
              <Link className="font-semibold hover:underline" to={'/media/' + ref}>
                {media.title}
              </Link>
              <p className="text-caption text-text-secondary">
                {[{ movie: 'Фильм', series: 'Сериал', anime: 'Аниме' }[media.type], media.year]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </>
          ) : library.isLoading ? (
            'Загрузка…'
          ) : (
            'Название недоступно'
          )}
        </div>
        {result ? (
          <Button
            size="small"
            disabled={added || change.isPending}
            onClick={() => change.mutate({ action: 'add', mediaRef: ref })}
          >
            {added ? 'В списке' : 'Добавить'}
          </Button>
        ) : (
          <>
            <Link className={actionLink.primary} to={'/media/' + ref + '?invite=' + peer.userId}>
              Пригласить
            </Link>
            <Button
              size="small"
              variant="subtle"
              disabled={change.isPending}
              onClick={() => change.mutate({ action: 'remove', mediaRef: ref })}
            >
              Убрать
            </Button>
          </>
        )}
      </li>
    );
  }

  return (
    <section className="space-y-4 rounded-card border border-border p-4">
      <Link className={actionLink.text} to="/profile?tab=friends">
        ← Все друзья
      </Link>
      <h1 className="text-heading wrap-anywhere">Посмотреть вместе с @{peer.handle}</h1>
      {list.isPending ? (
        <p>Загрузка…</p>
      ) : list.isError ? (
        <Button onClick={() => void list.refetch()}>Повторить загрузку списка</Button>
      ) : (
        <>
          <SearchInput
            aria-label="Добавить фильм или сериал"
            placeholder="Найти фильм или сериал"
            value={query}
            onQueryChange={setQuery}
          />
          {change.isError && <Feedback tone="error">Не удалось изменить список.</Feedback>}
          {search.status !== 'idle' &&
            (search.status === 'error' || search.status === 'paused' ? (
              <Button onClick={search.retry}>Повторить поиск</Button>
            ) : search.isPreviousResult || search.status === 'loading' ? (
              <p>Ищем…</p>
            ) : search.status === 'empty' ? (
              <p>Ничего не найдено</p>
            ) : (
              <ul className="max-h-80 space-y-2 overflow-y-auto">
                {search.items.map((item) => row(item.mediaRef, item, true))}
                {search.pagination.hasNextPage && (
                  <li>
                    <Button
                      disabled={search.pagination.isFetchingNextPage}
                      onClick={() => void search.pagination.fetchNextPage()}
                    >
                      Показать ещё
                    </Button>
                  </li>
                )}
              </ul>
            ))}
          <h2 className="font-semibold">Общий список · {refs.length}</h2>
          {refs.length ? (
            <ul className="space-y-2">
              {refs.map((ref) => row(ref, library.mediaByRequestedRef.get(ref)))}
            </ul>
          ) : (
            <p>Список пуст. Добавьте фильм или сериал через поиск.</p>
          )}
        </>
      )}
    </section>
  );
}
