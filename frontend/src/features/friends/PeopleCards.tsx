import { Link } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { AdminHeart } from '@/entities/profile';
import type { ProfileSearchResult } from '@/entities/profile/api/profileApi';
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
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-3 wide:gap-5">
      {profiles.map((profile) => {
        const person = byHandle.get(profile.handle);
        return (
          <li
            key={profile.handle}
            className={`flex min-w-0 flex-col gap-4 rounded-card border border-context-border p-3 transition-colors hover:border-action/50 sm:p-5 ${person?.status === 'friends' ? 'bg-linear-to-r from-watermark/10 via-watermark/10 via-55% to-surface/90' : 'bg-surface/80'}`}
          >
            <Link
              to={createPublicProfilePath(profile.handle)}
              className="group flex items-center gap-3 rounded-control focus-visible:outline-2 focus-visible:outline-action"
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
                <span className="block font-semibold wrap-anywhere text-text-primary">
                  {profile.displayName}
                  <AdminHeart isAdmin={profile.isAdmin} />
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
