import { Link } from 'react-router';
import { createPublicProfilePath } from '@/app/router/routes';
import { AdminHeart } from '@/entities/profile';
import type { ProfileSearchResult } from '@/entities/profile/api/profileApi';
import { ArrowRightIcon, ProfileIcon } from '@/shared';
import { FriendActions } from './FriendActions';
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
    <ul className="grid gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
      {profiles.map((profile) => {
        const person = byHandle.get(profile.handle);
        return (
          <li
            key={profile.handle}
            className="flex min-w-0 flex-col justify-between gap-3 rounded-card border border-context-border bg-surface-elevated p-3 transition-colors hover:border-action/50 sm:p-4"
          >
            <Link
              to={createPublicProfilePath(profile.handle)}
              className="group flex items-center gap-3 rounded-control focus-visible:outline-2 focus-visible:outline-action"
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
            {person && <FriendActions key={person.userId + person.status} person={person} />}
          </li>
        );
      })}
    </ul>
  );
}
