import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { useMediaSearchDraft } from '@/entities/media';
import { searchPublicProfiles } from '@/entities/profile';
import { ErrorState, Feedback, LoadingState, ProfileIcon, SearchInput } from '@/shared';

export function PeopleSearch() {
  const [params, setParams] = useSearchParams();
  const urlQuery = (params.get('q') ?? '').trim().slice(0, 31);
  const { searchValue, setSearchValue, isSearchDraftPending } = useMediaSearchDraft(urlQuery, (q) =>
    setParams({ tab: 'people', ...(q ? { q } : {}) }, { replace: true }),
  );
  const prefix = urlQuery.replace(/^@/, '').toLowerCase();
  const valid = /^[a-z0-9_]{3,30}$/.test(prefix);
  const query = useQuery({
    queryKey: ['public-profile-search', prefix],
    queryFn: ({ signal }) => searchPublicProfiles(prefix, signal),
    enabled: valid,
  });

  return (
    <section
      aria-label="Поиск людей"
      className="space-y-4 rounded-card border border-context-border bg-surface/50 p-4 sm:p-6"
    >
      <h1 data-page-heading tabIndex={-1} className="text-2xl font-semibold text-text-primary">
        Поиск людей
      </h1>
      <SearchInput
        data-page-search
        aria-label="Адрес профиля"
        maxLength={31}
        value={searchValue}
        placeholder="Поиск по @адресу профиля"
        onQueryChange={setSearchValue}
      />
      {!isSearchDraftPending && !valid && (
        <p className="text-sm text-text-secondary">
          Введите первые три символа адреса профиля или больше. Символ @ необязателен.
        </p>
      )}
      {(isSearchDraftPending || (valid && query.isPending)) && (
        <LoadingState label="Ищем профили…" />
      )}
      {valid && !isSearchDraftPending && query.isError && (
        <ErrorState
          variant="section"
          title="Не удалось найти профили"
          onRetry={() => void query.refetch()}
        />
      )}
      {valid && !isSearchDraftPending && query.data?.length === 0 && (
        <Feedback>Профили не найдены.</Feedback>
      )}
      {valid && !isSearchDraftPending && !!query.data?.length && (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {query.data.map((profile) => (
            <li key={profile.handle} className="min-w-0">
              <Link
                to={createPublicProfilePath(profile.handle)}
                className="flex items-center gap-3 rounded-control border border-context-border bg-surface p-3 hover:bg-watermark/15"
              >
                {profile.avatarUrl ? (
                  <img
                    src={profile.avatarUrl}
                    alt=""
                    loading="lazy"
                    className="size-10 rounded-full object-cover"
                  />
                ) : (
                  <ProfileIcon
                    aria-hidden="true"
                    className="size-10 shrink-0 rounded-full bg-watermark/10 p-2 text-accent-text"
                  />
                )}
                <span className="min-w-0">
                  <span className="block break-words font-semibold text-text-primary">
                    {profile.displayName}
                  </span>
                  <span className="block break-all text-sm text-text-secondary">
                    @{profile.handle}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
