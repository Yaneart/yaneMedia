import type { PrivateProfile } from '@/entities/profile';
import { ResponsiveMediaPoster } from '@/entities/media/ui/ResponsiveMediaPoster';
import { CheckIcon } from '@/shared/ui/Icons';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMediaSearch, type MediaSummary } from '@/entities/media';
import { useFriendsKey, type Person } from '@/features/friends/useFriends';
import {
  MoviesIcon,
  PlayIcon,
  Spinner,
  DeleteIcon,
  actionLink,
  Button,
  Feedback,
  SearchInput,
} from '@/shared';
import { apiRequest } from '@/shared/api';
import { useLibraryMedia } from '@/widgets/library-page';

export function SharedWatchlist({ peer, profile }: { peer: Person; profile: PrivateProfile }) {
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (window.matchMedia('(max-width: 639px)').matches)
      section.current?.scrollIntoView({ block: 'start' });
  }, []);
  const [limit, setLimit] = useState(8);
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

  const grid =
    'grid grid-cols-2 min-[540px]:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-3 gap-y-5 sm:gap-5';
  function row(ref: string, media?: MediaSummary, result = false) {
    const added = refs.includes(ref);
    const title = media?.title ?? 'Название недоступно';
    return (
      <li key={ref} className="relative flex min-w-0 flex-col gap-2">
        <Link
          to={'/media/' + ref}
          className="group flex flex-1 flex-col gap-2 rounded-control focus-visible:outline-2 focus-visible:outline-action"
        >
          <div className="relative aspect-[2/3] overflow-hidden rounded-overlay bg-surface-elevated ring-1 ring-context-border transition-shadow group-hover:ring-2 group-hover:ring-accent-text">
            {media ? (
              <ResponsiveMediaPoster media={media} sizes="(max-width: 420px) 42vw, 220px" />
            ) : (
              <div className="grid h-full place-items-center">
                {library.isLoading ? <Spinner size="small" /> : <MoviesIcon className="size-8" />}
              </div>
            )}
          </div>
          <div>
            <span className="line-clamp-2 font-semibold wrap-anywhere group-hover:text-accent-text">
              {title}
            </span>
            {media && (
              <span className="mt-0.5 block text-caption text-text-secondary">
                {[{ movie: 'Фильм', series: 'Сериал', anime: 'Аниме' }[media.type], media.year]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
        </Link>
        <Button
          iconOnly
          variant="bare"
          className="absolute top-2 right-2 bg-black/75 text-white shadow-md backdrop-blur-sm hover:bg-black/95 disabled:opacity-100!"
          title={result ? (added ? 'В списке' : 'Добавить в общий список') : 'Убрать из списка'}
          aria-label={
            (result ? (added ? 'В списке' : 'Добавить') : 'Убрать из списка') + ' «' + title + '»'
          }
          disabled={change.isPending || (result && added)}
          onClick={() => change.mutate({ action: result ? 'add' : 'remove', mediaRef: ref })}
        >
          {result ? (
            added ? (
              <CheckIcon aria-hidden className="size-6" />
            ) : (
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                className="size-6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            )
          ) : (
            <DeleteIcon aria-hidden className="size-5" />
          )}
        </Button>
        {!result && (
          <Link
            className={actionLink.subtle + ' px-1!'}
            to={'/media/' + ref + '?invite=' + peer.userId}
          >
            <PlayIcon aria-hidden className="size-4" />
            Пригласить
          </Link>
        )}
      </li>
    );
  }

  return (
    <section
      ref={section}
      className="scroll-mt-20 social-enter space-y-5 rounded-card border border-context-border bg-surface/50 p-3 sm:p-5"
    >
      <title>Посмотреть вместе — yaneMedia</title>
      <Link className={actionLink.text} to="/profile?tab=friends">
        ← Все друзья
      </Link>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex -space-x-3">
          {[profile, peer].map((p) => (
            <span
              key={p.handle}
              className="grid size-14 place-items-center overflow-hidden rounded-full bg-surface-elevated text-xl font-semibold text-accent-text ring-2 ring-context-border"
            >
              {p.avatarUrl ? (
                <img alt="" className="size-full object-cover" src={p.avatarUrl} />
              ) : (
                Array.from(p.displayName)[0]
              )}
            </span>
          ))}
        </div>
        <div className="min-w-0">
          <h2 className="text-heading">Посмотреть вместе</h2>
          <p className="wrap-anywhere text-text-secondary">
            Вы и {peer.displayName} · @{peer.handle}
          </p>
        </div>
      </div>
      {list.isPending ? (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Button onClick={() => void list.refetch()}>Повторить загрузку списка</Button>
      ) : (
        <>
          <SearchInput
            aria-label="Добавить фильм или сериал"
            placeholder="Найти фильм или сериал"
            value={query}
            onQueryChange={(value) => {
              setQuery(value);
              setLimit(8);
            }}
          />
          {change.isError && <Feedback tone="error">Не удалось изменить список.</Feedback>}
          {search.status !== 'idle' &&
            (search.status === 'error' || search.status === 'paused' ? (
              <Feedback
                tone="error"
                actions={
                  <Button variant="subtle" onClick={search.retry}>
                    Повторить
                  </Button>
                }
              >
                Не удалось выполнить поиск.
              </Feedback>
            ) : search.isPreviousResult || search.status === 'loading' ? (
              <Feedback loading>Ищем фильмы и сериалы…</Feedback>
            ) : search.status === 'empty' ? (
              <Feedback>Ничего не нашли. Попробуйте другое название.</Feedback>
            ) : (
              <ul className={grid} aria-label="Результаты поиска">
                {search.items.slice(0, limit).map((item) => row(item.mediaRef, item, true))}
                {(limit < search.items.length || search.pagination.hasNextPage) && (
                  <li className="col-span-full text-center">
                    <Button
                      disabled={search.pagination.isFetchingNextPage}
                      variant="subtle"
                      onClick={() => {
                        if (limit >= search.items.length) void search.pagination.fetchNextPage();
                        setLimit(limit + 8);
                      }}
                    >
                      {search.pagination.isFetchingNextPage ? (
                        <Spinner size="small" />
                      ) : (
                        'Показать ещё'
                      )}
                    </Button>
                  </li>
                )}
              </ul>
            ))}
          <h2 className="border-t border-context-border pt-5 text-lg font-semibold">
            Общий список · {refs.length}
          </h2>
          {refs.length ? (
            <ul className={grid}>
              {refs.map((ref) => row(ref, library.mediaByRequestedRef.get(ref)))}
            </ul>
          ) : (
            <div className="grid justify-items-center gap-2 rounded-card bg-surface/40 px-4 py-12 text-center">
              <MoviesIcon className="mb-2 size-14 rounded-full bg-watermark/15 p-3 text-accent-text" />
              <h3 className="text-xl font-semibold">Что посмотрим?</h3>
              <p className="max-w-sm text-text-secondary">
                Найдите фильм или сериал выше. Вы оба можете пополнять список.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
