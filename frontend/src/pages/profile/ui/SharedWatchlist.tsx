import { routePaths, createMediaPath } from '@/shared/routing/routes';
import AddIcon from '@mingcute/react/core-regular/add';
import BookmarksIcon from '@mingcute/react/core-regular/bookmarks';
import { ArrowRightIcon } from '@/shared/ui/Icons';
import { WatchlistSearch } from './WatchlistSearch';
import type { PrivateProfile } from '@/entities/profile';
import { ResponsiveMediaPoster } from '@/entities/media/ui/ResponsiveMediaPoster';
import { VirtualGrid } from '@/shared/ui/VirtualGrid';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MediaBackdropArtwork } from '@/entities/media/ui/MediaBackdropArtwork';
import type { MediaSummary } from '@/entities/media';
import { useFriendsKey, type Person } from '@/features/friends/useFriends';
import {
  MoviesIcon,
  PlayIcon,
  Spinner,
  DeleteIcon,
  actionLink,
  Button,
  ConfirmDialog,
} from '@/shared';
import { apiRequest } from '@/shared/api';
import { useLibraryMedia } from '@/widgets/library-page';

export function SharedWatchlist({ peer, profile }: { peer: Person; profile: PrivateProfile }) {
  const section = useRef<HTMLElement>(null);

  // Keep the grid stable while several titles are added in the search dialog.
  const [searchSnapshot, setSearchSnapshot] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<{ ref: string; title: string } | null>(null);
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
  useLayoutEffect(() => {
    if (!list.isPending && window.matchMedia('(max-width: 639px)').matches)
      section.current?.scrollIntoView({ block: 'start' });
  }, [list.isPending]);

  const refs = list.isError ? [] : (list.data ?? []);

  const visibleRefs = searchSnapshot ?? refs;
  const change = useMutation({
    mutationFn: (body: { action: 'add' | 'remove'; mediaRef: string }) =>
      apiRequest<string[]>(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body: JSON.stringify(body),
      }),
    onSuccess: (next) => {
      client.setQueryData(queryKey, next);
      setRemoving(null);
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });

  function openSearch() {
    change.reset();
    setSearchSnapshot(refs);
  }

  return (
    <section
      ref={section}
      className="@container social-enter scroll-mt-20 rounded-card border border-context-border bg-surface/50 p-3 sm:p-5"
    >
      <title>Посмотреть вместе — yaneMedia</title>
      <header className="flex flex-wrap items-center gap-3 @2xl:gap-5">
        <Link
          aria-label="Все друзья"
          data-hint="Все друзья"
          className={actionLink.subtle + ' size-11 shrink-0 px-0!'}
          to={routePaths.friends}
        >
          <ArrowRightIcon aria-hidden className="size-5 rotate-180" />
        </Link>
        <div className="hidden -space-x-3 @md:flex">
          {[profile, peer].map((p) => (
            <span
              key={p.handle}
              className="grid size-12 place-items-center overflow-hidden rounded-full bg-surface-elevated text-lg font-semibold text-accent-text ring-2 ring-context-border"
            >
              {p.avatarUrl ? (
                <img alt="" className="size-full object-cover" src={p.avatarUrl} />
              ) : (
                Array.from(p.displayName)[0]
              )}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold @xs:text-xl @xl:text-2xl">Посмотреть вместе</h2>
          <p
            className="truncate text-caption text-text-secondary"
            data-hint={peer.displayName + ' · @' + peer.handle}
          >
            Вы и {peer.displayName} · @{peer.handle}
          </p>
        </div>
        {visibleRefs.length > 0 && (
          <Button className="w-full @2xl:w-auto" onClick={openSearch}>
            <AddIcon aria-hidden className="size-5" />
            Добавить в список
          </Button>
        )}
      </header>
      {list.isPending ? (
        <div className="grid place-items-center py-12">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Button className="mt-5" onClick={() => void list.refetch()}>
          Повторить загрузку списка
        </Button>
      ) : visibleRefs.length ? (
        <>
          <h3 className="my-4 flex items-center gap-2 text-sm font-semibold text-text-secondary after:ml-2 after:h-px after:flex-1 after:bg-context-border">
            <BookmarksIcon aria-hidden className="size-5" />
            Общий список
            <span className="rounded-full bg-text-primary/10 px-2 py-0.5 text-xs tabular-nums text-text-primary">
              {visibleRefs.length}
            </span>
          </h3>
          <WatchGrid refs={visibleRefs} peerHandle={peer.handle} onRemove={setRemoving} />
        </>
      ) : (
        <div className="mt-5 grid justify-items-center gap-3 rounded-card bg-surface-elevated/80 px-4 py-10 text-center @xl:py-16">
          <BookmarksIcon
            aria-hidden
            className="mb-1 size-16 rounded-full bg-watermark/15 p-4 text-accent-text"
          />
          <h3 className="text-heading">Что посмотрим?</h3>
          <p className="max-w-sm text-balance text-text-secondary">
            Добавьте первый фильм или сериал. Вы оба сможете пополнять этот список.
          </p>
          <Button className="mt-2" onClick={openSearch}>
            <AddIcon aria-hidden className="size-5" />
            Добавить в список
          </Button>
        </div>
      )}
      {searchSnapshot && (
        <WatchlistSearch
          refs={refs}
          pending={change.isPending ? change.variables.mediaRef : undefined}
          failed={change.isError}
          onAdd={(mediaRef) => change.mutate({ action: 'add', mediaRef })}
          onClose={() => {
            if (!change.isPending) setSearchSnapshot(null);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Убрать из общего списка?"
          confirmLabel="Убрать"
          pending={change.isPending}
          error={
            change.isError && change.variables.action === 'remove'
              ? 'Не удалось убрать из списка. Попробуйте ещё раз.'
              : undefined
          }
          onCancel={() => {
            change.reset();
            setRemoving(null);
          }}
          onConfirm={() => change.mutate({ action: 'remove', mediaRef: removing.ref })}
        >
          «{removing.title}» исчезнет из списка у вас обоих.
        </ConfirmDialog>
      )}
    </section>
  );
}

const WatchGrid = memo(function WatchGrid({
  refs,
  peerHandle,
  onRemove,
}: {
  refs: string[];
  peerHandle: string;
  onRemove: (item: { ref: string; title: string }) => void;
}) {
  const library = useLibraryMedia(refs);
  return (
    <VirtualGrid
      role="list"
      enabled={refs.length > 48}
      measureBeforeRendering
      estimatedRowHeight={215}
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,28rem),1fr))] gap-3 @xl:gap-4"
    >
      {refs.map((ref) => {
        const media = library.mediaByRequestedRef.get(ref);
        const title = media?.title ?? (library.isLoading ? 'Загружаем…' : 'Название недоступно');
        return (
          <div role="listitem" key={ref} className="@container">
            <WatchCard
              media={media}
              title={title}
              mediaRef={ref}
              peerHandle={peerHandle}
              onRemove={() => onRemove({ ref, title })}
            />
          </div>
        );
      })}
    </VirtualGrid>
  );
});

function WatchCard({
  media,
  title,
  mediaRef,
  peerHandle,
  onRemove,
}: {
  media?: MediaSummary;
  title: string;
  mediaRef: string;
  peerHandle: string;
  onRemove: () => void;
}) {
  const artwork = media?.backdrop ?? media?.poster;
  const path = createMediaPath(media?.slug || mediaRef);
  return (
    <article className="group relative isolate grid h-full grid-cols-[30%_1fr] gap-3 overflow-hidden rounded-overlay border border-context-border bg-surface-elevated p-3 transition-colors hover:border-text-primary/25 @sm:grid-cols-[7rem_1fr] @sm:gap-5 @sm:p-4 @3xl:grid-cols-[9rem_1fr] @3xl:p-5 motion-reduce:transition-none">
      {artwork && (
        <MediaBackdropArtwork
          artwork={artwork}
          responsive="storage"
          fit="cover"
          loading="lazy"
          transparentBackground
          className={
            'pointer-events-none absolute inset-y-0 right-0 -z-10 w-full mask-l-from-0% mask-l-to-90% opacity-10 motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-105 @3xl:w-1/2 ' +
            (media?.backdrop
              ? '@max-3xl:in-[[data-theme=light]]:opacity-25 @max-3xl:in-[[data-theme=light]]:mask-l-to-75% @3xl:opacity-85 @3xl:mask-l-to-75%'
              : 'blur-xl')
          }
          imageClassName="motion-safe:transition-opacity motion-safe:duration-500"
        />
      )}
      <Link
        to={path}
        className="group/link col-span-full grid grid-cols-subgrid items-center rounded-control focus-visible:outline-2 focus-visible:outline-action @3xl:pr-[43%] @sm:row-start-1"
      >
        <div className="relative grid aspect-2/3 place-items-center overflow-hidden rounded-control bg-surface shadow-lg ring-1 ring-context-border">
          {media ? (
            <ResponsiveMediaPoster media={media} sizes="10rem" />
          ) : (
            <MoviesIcon aria-hidden className="size-7" />
          )}
        </div>
        <div className="min-w-0 @sm:self-start @sm:pt-2 @sm:pb-14">
          <p className="text-caption text-text-secondary in-[[data-theme=light]]:text-text-primary/75">
            {media &&
              [{ movie: 'Фильм', series: 'Сериал', anime: 'Аниме' }[media.type], media.year]
                .filter(Boolean)
                .join(' · ')}
          </p>
          <h4 className="mt-1 line-clamp-3 text-base leading-tight font-semibold wrap-anywhere transition-colors group-hover/link:text-accent-text @sm:text-xl @3xl:text-2xl">
            {title}
          </h4>
          {media?.genres.length ? (
            <p className="mt-1 line-clamp-1 text-caption text-text-secondary in-[[data-theme=light]]:text-text-primary/75">
              {media.genres.slice(0, 3).join(' · ')}
            </p>
          ) : null}
          {media?.shortDescription && (
            <p className="mt-3 hidden max-w-xl text-sm text-text-secondary @3xl:line-clamp-2">
              {media.shortDescription}
            </p>
          )}
        </div>
      </Link>
      <div className="relative col-span-full flex gap-2 @sm:col-start-2 @sm:row-start-1 @sm:self-end @sm:justify-self-start">
        <Link
          className={
            actionLink.primary +
            ' flex-1 scroll-mb-24 px-2! hover:bg-[#315fbd] hover:text-white hover:opacity-100! @sm:px-5!'
          }
          to={path + '?invite=' + encodeURIComponent(peerHandle)}
        >
          <PlayIcon aria-hidden className="size-4" />
          Пригласить
        </Link>
        <Button
          iconOnly
          variant="subtle"
          className="scroll-mb-24 hover:border-error/40 hover:bg-error/10 hover:text-error"
          data-hint="Убрать из списка"
          aria-label={'Убрать из списка «' + title + '»'}
          onClick={onRemove}
        >
          <DeleteIcon aria-hidden className="size-5" />
        </Button>
      </div>
    </article>
  );
}
