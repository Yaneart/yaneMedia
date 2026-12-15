import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { PeopleCards } from '@/features/friends/PeopleCards';
import { useFriends } from '@/features/friends/useFriends';
import {
  ProfileSearchField,
  searchPublicProfiles,
  useProfileSearchDraft,
} from '@/entities/profile';
import { Button, Feedback, EmptyState, ErrorState, LoadingState, ProfileIcon } from '@/shared';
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

  const friends = useFriends(profiles?.map((p) => p.handle) ?? []);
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

          {friends.isError && (
            <Feedback
              tone="error"
              actions={
                <Button size="small" variant="subtle" onClick={() => void friends.refetch()}>
                  Повторить
                </Button>
              }
            >
              Не удалось загрузить действия с друзьями.
            </Feedback>
          )}
          <PeopleCards profiles={profiles} actions={friends.data} />
        </div>
      )}
    </section>
  );
}
