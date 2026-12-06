import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import {
  ProfileSearchField,
  searchPublicProfiles,
  AdminHeart,
  useProfileSearchDraft,
} from '@/entities/profile';
import { ArrowRightIcon, EmptyState, ErrorState, LoadingState, ProfileIcon } from '@/shared';
import { SearchHeader } from './SearchHeader';

export function PeopleSearch({ tabs }: { tabs: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const search = useProfileSearchDraft(params.get('q'), (q) =>
    setParams({ tab: 'people', ...(q ? { q } : {}) }, { replace: true }),
  );
  const { term, valid, isSearchDraftPending } = search;
  const query = useQuery({
    queryKey: ['public-profile-search', term],
    queryFn: ({ signal }) => searchPublicProfiles(term, signal),
    enabled: valid,
  });
  const loading = isSearchDraftPending || (valid && query.isPending && !query.isPaused);
  const profiles = valid && !isSearchDraftPending ? query.data : undefined;

  return (
    <section className="space-y-4 sm:space-y-6">
      <SearchHeader
        tabs={tabs}
        peopleField={
          <ProfileSearchField
            {...search}
            placeholder="Имя или @адрес"
            inputClassName="max-sm:text-base wide:min-h-12"
            hintClassName="lg:pr-56 lg:leading-snug"
          />
        }
      />

      {loading && <LoadingState label="Ищем профили…" />}
      {!loading && valid && !profiles && query.isPaused && (
        <EmptyState
          title="Нет подключения к сети"
          description="Поиск начнётся, когда соединение восстановится."
          className="min-h-48 rounded-card bg-surface-elevated"
        />
      )}
      {!loading && valid && query.isError && (
        <ErrorState
          variant="section"
          title="Не удалось найти профили"
          onRetry={() => void query.refetch()}
          className="rounded-card bg-surface-elevated"
        />
      )}
      {profiles?.length === 0 && !query.isError && (
        <EmptyState
          role="status"
          title="Профили не найдены"
          description="Попробуйте другое имя или проверьте адрес профиля."
          icon={<ProfileIcon aria-hidden="true" className="size-6" />}
          className="min-h-48 rounded-card bg-surface-elevated"
        />
      )}
      {!!profiles?.length && (
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:mb-4">
            <h2 className="text-xs font-semibold tracking-wide text-accent-text uppercase sm:text-caption">
              Результаты поиска
            </h2>
            <p
              role="status"
              className="rounded-full bg-watermark/10 px-3 py-1 text-caption text-text-secondary"
            >
              Найдено: {profiles.length}
            </p>
          </div>

          <ul className="grid gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
            {profiles.map((profile) => (
              <li key={profile.handle} className="min-w-0">
                <Link
                  to={createPublicProfilePath(profile.handle)}
                  className="group flex h-full items-center gap-3 rounded-card border border-context-border bg-surface-elevated p-3 transition-colors hover:border-action/50 hover:bg-watermark/10 focus-visible:outline-2 focus-visible:outline-action motion-reduce:transition-none sm:p-4"
                >
                  <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 text-accent-text ring-1 ring-context-border sm:size-12">
                    {profile.avatarUrl ? (
                      <img
                        src={profile.avatarUrl}
                        alt=""
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <ProfileIcon aria-hidden="true" className="size-5" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold wrap-anywhere text-text-primary">
                      {profile.displayName}
                      <AdminHeart isAdmin={profile.isAdmin} />
                    </span>
                    <span className="mt-0.5 block text-caption wrap-anywhere text-text-secondary">
                      @{profile.handle}
                    </span>
                  </span>
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-text-secondary group-hover:text-accent-text group-focus-visible:text-accent-text"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
