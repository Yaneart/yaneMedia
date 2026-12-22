import { createMediaPath } from '@/shared/routing/routes';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import AddIcon from '@mingcute/react/core-regular/add';
import { useMediaSearch } from '@/entities/media';
import { ResponsiveMediaPoster } from '@/entities/media/ui/ResponsiveMediaPoster';
import { Button, SearchInput, Feedback, Spinner, MoviesIcon } from '@/shared';
import { CheckIcon, CloseIcon } from '@/shared/ui/Icons';
import { isBackdropClick } from '@/shared/ui/isBackdropClick';

type SearchProps = {
  refs: string[];
  pending?: string;
  failed: boolean;
  onAdd: (ref: string) => void;
  onClose: () => void;
};

export function WatchlistSearch({ refs, pending, failed, onAdd, onClose }: SearchProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  const [query, setQuery] = useState('');
  const search = useMediaSearch({ query });
  const listed = useMemo(() => new Set(refs), [refs]);
  const { pagination } = search;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector('input')?.focus();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="watch-search-title"
      className="social-enter fixed inset-0 m-auto h-[min(42rem,90dvh)] w-[calc(100%-1rem)] max-w-2xl overflow-clip overscroll-contain yane-content-scrollbar rounded-card border border-border bg-popover text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-xs open:flex open:flex-col"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdrop.current = event.button === 0 && isBackdropClick(event);
      }}
      onClick={(event) => {
        if (backdrop.current && isBackdropClick(event)) onClose();
        backdrop.current = false;
      }}
    >
      <header className="shrink-0 space-y-3 border-b border-border p-3 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id="watch-search-title" className="text-lg font-semibold sm:text-xl">
              Добавить в список
            </h2>
            <p aria-live="polite" className="text-caption text-text-secondary">
              {failed ? (
                <span className="text-error">Не удалось добавить</span>
              ) : (
                <>В общем списке · {refs.length}</>
              )}
            </p>
          </div>
          <Button
            variant="ghost"
            disabled={!!pending}
            iconOnly
            aria-label="Закрыть поиск"
            onClick={onClose}
          >
            <CloseIcon aria-hidden className="size-6" />
          </Button>
        </div>
        <SearchInput
          aria-label="Поиск по каталогу"
          placeholder="Найти фильм или сериал"
          value={query}
          onQueryChange={setQuery}
        />
      </header>
      <div
        key={query.trim()}
        className="yane-content-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-3"
      >
        {search.status === 'idle' ? (
          <div className="grid h-full content-center justify-items-center gap-3 px-4 text-center text-text-secondary">
            <MoviesIcon aria-hidden className="size-14 text-accent-text" />
            <p className="max-w-xs text-balance">
              Найдите фильм или сериал и нажмите «+». Можно добавить сразу несколько.
            </p>
          </div>
        ) : search.status === 'error' || search.status === 'paused' ? (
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
          <>
            <ul aria-label="Результаты поиска" className="social-enter space-y-1">
              {search.items.map((media) => {
                const added = listed.has(media.mediaRef);
                const label = added ? 'В списке' : 'Добавить';
                return (
                  <li
                    key={media.mediaRef}
                    className="flex items-center gap-2 rounded-overlay p-2 transition-colors hover:bg-interactive-hover sm:gap-4"
                  >
                    <Link
                      className="group flex min-w-0 flex-1 items-center gap-3 rounded-control focus-visible:outline-action"
                      to={createMediaPath(media.slug || media.mediaRef)}
                    >
                      <div className="relative aspect-2/3 w-12 shrink-0 overflow-hidden rounded-lg bg-surface sm:w-14">
                        <ResponsiveMediaPoster media={media} sizes="4rem" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="line-clamp-2 text-sm font-semibold wrap-anywhere transition-colors group-hover:text-accent-text sm:text-base">
                          {media.title}
                        </h3>
                        <p className="mt-1 text-caption text-text-secondary">
                          {[
                            { movie: 'Фильм', series: 'Сериал', anime: 'Аниме' }[media.type],
                            media.year,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    </Link>
                    <Button
                      variant={added ? 'bare' : 'subtle'}
                      size="custom"
                      className={
                        'h-11 w-11 shrink-0 disabled:opacity-100! sm:w-32 sm:text-sm ' +
                        (added
                          ? 'bg-success/10 text-success'
                          : 'hover:bg-action hover:text-action-text')
                      }
                      data-hint={label}
                      aria-label={label + ' «' + media.title + '»'}
                      disabled={!!pending || added}
                      onClick={() => onAdd(media.mediaRef)}
                    >
                      {pending === media.mediaRef ? (
                        <span
                          aria-hidden
                          className="size-5 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
                        />
                      ) : added ? (
                        <CheckIcon aria-hidden className="social-enter size-5" />
                      ) : (
                        <AddIcon aria-hidden className="size-5" />
                      )}
                      <span className="hidden sm:inline">{label}</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
            {pagination.hasNextPage && (
              <Button
                className="my-2 w-full"
                variant="subtle"
                disabled={pagination.isFetchingNextPage}
                onClick={() => void pagination.fetchNextPage()}
              >
                {pagination.isFetchingNextPage ? (
                  <Spinner size="small" />
                ) : pagination.isFetchNextPageError ? (
                  'Повторить загрузку'
                ) : (
                  'Показать ещё'
                )}
              </Button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
