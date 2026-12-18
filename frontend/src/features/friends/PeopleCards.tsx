import { Link } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { AdminHeart } from '@/entities/profile';
import type { ProfileSearchResult } from '@/entities/profile/api/profileApi';
import { CheckIcon } from '@/shared/ui/Icons';
import { ArrowRightIcon } from '@/shared';
import { FriendActions, FriendPresence } from './FriendActions';
import type { Person } from './useFriends';

export function PeopleCards({
  profiles,
  actions,
}: {
  profiles: ProfileSearchResult[];
  actions?: Person[];
}) {
  const byHandle = new Map(actions?.map((row) => [row.handle, row]));
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,calc(var(--spacing)*88)),1fr))] gap-3 wide:gap-5">
      {profiles.map((profile) => {
        const person = byHandle.get(profile.handle);
        return (
          <li
            key={profile.handle}
            className="flex min-w-0 flex-col gap-4 rounded-card border border-context-border bg-surface-elevated p-4 transition-colors duration-200 hover:border-watermark/50 focus-within:border-watermark/60 motion-reduce:transition-none wide:p-5"
          >
            <Link
              to={createPublicProfilePath(profile.handle)}
              className="group flex flex-1 items-center gap-3 rounded-control focus-visible:outline-2 focus-visible:outline-action"
            >
              <span
                data-online={person?.online}
                className="data-[online=true]:ring-2 data-[online=true]:ring-accent-text data-[online=true]:ring-offset-2 data-[online=true]:ring-offset-surface grid size-11 shrink-0 place-items-center overflow-hidden rounded-full bg-watermark/15 text-accent-text ring-1 ring-context-border sm:size-12"
              >
                {profile.avatarUrl ? (
                  <img
                    src={profile.avatarUrl}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                ) : (
                  <span aria-hidden className="text-xl font-semibold">
                    {Array.from(profile.displayName)[0]?.toUpperCase()}
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold transition-colors group-hover:text-accent-text wrap-anywhere text-text-primary">
                  {profile.displayName}
                  <AdminHeart isAdmin={profile.isAdmin} />
                  {person?.status === 'friends' && (
                    <span
                      title="В друзьях"
                      className="ml-1.5 inline-flex size-4 items-center justify-center rounded-full bg-watermark/15 align-middle text-accent-text"
                    >
                      <CheckIcon aria-hidden className="size-3" />
                      <span className="sr-only">В друзьях</span>
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-caption wrap-anywhere text-text-secondary">
                  @{profile.handle}
                </span>
              </span>
              {person?.status === 'friends' ? (
                <FriendPresence person={person} />
              ) : (
                <ArrowRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-text-secondary group-hover:text-accent-text group-focus-visible:text-accent-text"
                />
              )}
            </Link>
            {person && <FriendActions key={person.userId + person.status} person={person} />}
          </li>
        );
      })}
    </ul>
  );
}
