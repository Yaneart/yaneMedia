import { Link } from 'react-router';
import UserAddIcon from '@mingcute/react/core-regular/user-add';
import TimeIcon from '@mingcute/react/core-regular/time';
import UserForbidIcon from '@mingcute/react/core-regular/user-forbid';
import { createPublicProfilePath } from '@/shared/routing/routes';
import { AdminHeart } from '@/entities/profile';
import type { ProfileSearchResult } from '@/entities/profile/api/profileApi';
import { CheckIcon } from '@/shared/ui/Icons';
import { ArrowRightIcon, PlayIcon } from '@/shared';
import { FriendActions, FriendPresence } from './FriendActions';
import type { Person } from '@/features/friends/useFriends';

const relationship = {
  incoming: { icon: UserAddIcon, label: 'Хочет добавить вас в друзья' },
  outgoing: { icon: TimeIcon, label: 'Заявка отправлена' },
  blocked: { icon: UserForbidIcon, label: 'В блокировках' },
  friends: { icon: CheckIcon, label: 'В друзьях' },
};

export function PeopleCards({
  profiles,
  actions,
}: {
  profiles: ProfileSearchResult[];
  actions?: Person[];
}) {
  const byHandle = new Map(actions?.map((row) => [row.handle, row]));
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,calc(var(--spacing)*88)),1fr))] items-start gap-3 wide:gap-5">
      {profiles.map((profile) => {
        const person = byHandle.get(profile.handle);
        const watching = person?.status === 'friends' && !!person.watching;
        const status = person?.status;
        const info =
          status && status !== 'none' && status !== 'unavailable' ? relationship[status] : null;
        const showPresence = watching || person?.online !== undefined;
        return (
          <li
            key={profile.handle}
            data-watching={watching}
            className="flex min-w-0 flex-col gap-2 data-[watching=true]:border-watermark/40 data-[watching=true]:bg-linear-to-br data-[watching=true]:from-watermark/20 data-[watching=true]:to-transparent rounded-card border border-context-border bg-surface-elevated p-4 transition-colors duration-200 hover:border-watermark/50 focus-within:border-watermark/60 motion-reduce:transition-none wide:p-5"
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
                  <span aria-hidden className="text-xl font-semibold">
                    {Array.from(profile.displayName)[0]?.toUpperCase()}
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  data-hint={profile.displayName}
                  className="block truncate font-semibold transition-colors group-hover:text-accent-text text-text-primary"
                >
                  {profile.displayName}
                  <AdminHeart isAdmin={profile.isAdmin} />
                  {status === 'friends' && showPresence && (
                    <span
                      data-hint="В друзьях"
                      className="ml-1.5 inline-flex size-4 items-center justify-center rounded-full bg-watermark/15 align-middle text-accent-text"
                    >
                      <CheckIcon aria-hidden className="size-3" />
                      <span className="sr-only">В друзьях</span>
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block truncate text-caption text-text-secondary">
                  @{profile.handle}
                </span>
              </span>
              {watching && <FriendPresence person={person} />}
              {!info && (
                <ArrowRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-text-secondary group-hover:text-accent-text group-focus-visible:text-accent-text"
                />
              )}
            </Link>
            {person && info && (
              <div className="flex h-10 min-w-0 items-center">
                {watching ? (
                  <Link
                    key={person.watching}
                    to={createPublicProfilePath(profile.handle)}
                    data-hint={person.watching}
                    className="social-enter flex min-w-0 items-center gap-2 rounded-control text-sm leading-5 text-accent-text focus-visible:outline-2 focus-visible:outline-action"
                  >
                    <PlayIcon aria-hidden className="size-4 shrink-0" />
                    <span className="line-clamp-2 text-balance wrap-anywhere">
                      Смотрит{' '}
                      <bdi className="font-medium text-text-primary">«{person.watching}»</bdi>
                    </span>
                  </Link>
                ) : status === 'friends' && showPresence ? (
                  <FriendPresence person={person} />
                ) : (
                  <span className="inline-flex items-center gap-2 text-caption font-medium text-text-secondary">
                    <info.icon aria-hidden className="size-4 shrink-0" />
                    {info.label}
                  </span>
                )}
              </div>
            )}
            {person && <FriendActions key={person.userId + person.status} person={person} />}
          </li>
        );
      })}
    </ul>
  );
}
