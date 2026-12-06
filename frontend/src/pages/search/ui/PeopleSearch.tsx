import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import {
  ProfileSearchFeedback,
  ProfileSearchField,
  searchPublicProfiles,
  useProfileSearchDraft,
} from '@/entities/profile';
import { ProfileIcon } from '@/shared';

export function PeopleSearch() {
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

  return (
    <section
      aria-label="Поиск людей"
      className="space-y-4 rounded-card border border-context-border bg-surface/50 p-4 sm:p-6"
    >
      <h1 data-page-heading tabIndex={-1} className="text-2xl font-semibold text-text-primary">
        Поиск людей
      </h1>
      <ProfileSearchField {...search} />
      <ProfileSearchFeedback
        valid={valid}
        isSearchDraftPending={isSearchDraftPending}
        query={query}
      />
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
