import type { ComponentType } from 'react';
import { Link } from 'react-router';

import { routePaths } from '@/shared/routing/routes';
import type { PublicProfile } from '@/entities/profile';
import { ProfileHeader } from '@/entities/profile/ui/ProfileHeader';
import { FriendActions, FriendPresence, WatchingActivity } from '@/features/friends/FriendActions';
import { useFriends } from '@/features/friends/useFriends';
import { Button } from '@/shared';
import { CommentIcon, FavoriteIcon, ProfileIcon, StarIcon, type IconProps } from '@/shared';
import { getProfileInitial } from '@/pages/profile/model/profilePresentation';
import { formatProfileJoinedAt } from '../model/publicProfilePresentation';

type PublicProfileHeaderProps = {
  profile: PublicProfile;
  isOwner: boolean;
};

function Count({
  count,
  label,
  icon: Icon,
}: {
  count: number;
  label: string;
  icon: ComponentType<IconProps>;
}) {
  return (
    <div className="relative min-w-0 rounded-control border border-context-border bg-surface-elevated/65 p-2.5 wide:p-3">
      <dt className="wrap-anywhere text-caption text-text-secondary sm:pr-5">{label}</dt>
      <Icon
        aria-hidden="true"
        className="absolute top-2.5 right-2.5 hidden size-4 text-accent-text sm:block"
      />
      <dd className="mt-1 text-xl font-semibold tabular-nums text-text-primary">{count}</dd>
    </div>
  );
}

export function PublicProfileHeader({ profile, isOwner }: PublicProfileHeaderProps) {
  const friends = useFriends(isOwner ? [] : [profile.handle]);
  const person = friends.data?.[0];
  const counts = [
    { count: profile.counts.reviews, label: 'Рецензии', icon: ProfileIcon },
    { count: profile.counts.comments, label: 'Комментарии', icon: CommentIcon },
    ...(!profile.visibility.ratings || profile.counts.ratings === null
      ? []
      : [{ count: profile.counts.ratings, label: 'Оценки', icon: StarIcon }]),
    ...(!profile.visibility.favorites || profile.counts.favorites === null
      ? []
      : [{ count: profile.counts.favorites, label: 'Избранное', icon: FavoriteIcon }]),
  ];

  return (
    <ProfileHeader
      profile={profile}
      presence={<FriendPresence person={person} />}
      initial={getProfileInitial(profile.displayName, profile.handle)}
      detail={formatProfileJoinedAt(profile.joinedAt)}
      actions={
        isOwner ? (
          <Link
            to={`${routePaths.profile}?edit=profile`}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-context-border bg-surface px-3 text-sm font-semibold text-text-primary hover:bg-watermark/15 focus-visible:outline-2 focus-visible:outline-action"
          >
            <ProfileIcon aria-hidden="true" className="size-4 text-accent-text" />
            Редактировать
          </Link>
        ) : person ? (
          <FriendActions key={person.userId + person.status} person={person} inProfile />
        ) : friends.isError ? (
          <Button variant="subtle" onClick={() => void friends.refetch()}>
            Повторить загрузку друзей
          </Button>
        ) : null
      }
    >
      {person && <WatchingActivity person={person} />}
      <dl
        className={`grid grid-cols-2 gap-2 wide:gap-3 ${counts.length > 2 ? 'lg:grid-cols-4' : 'sm:grid-cols-2'}`}
      >
        {counts.map((item) => (
          <Count key={item.label} {...item} />
        ))}
      </dl>
    </ProfileHeader>
  );
}
