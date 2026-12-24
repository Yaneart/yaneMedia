import { useState } from 'react';
import { getProfileInitial, type PublicProfile } from '../model/profile';

type AuthorAvatarProps = {
  user: Pick<PublicProfile, 'displayName' | 'handle' | 'avatarUrl'>;
  variant: 'comment' | 'review';
};

export function AuthorAvatar({ user, variant }: AuthorAvatarProps) {
  const [failed, setFailed] = useState(false);
  const review = variant === 'review';

  if (!user.avatarUrl || failed) {
    return (
      <span
        className={`grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 font-semibold text-accent-text ${review ? 'text-sm' : 'text-xs'}`}
      >
        {getProfileInitial(user.displayName, user.handle)}
      </span>
    );
  }

  return (
    <img
      src={user.avatarUrl}
      alt=""
      loading={review ? 'lazy' : undefined}
      decoding={review ? 'async' : undefined}
      className={`size-9 rounded-full bg-control object-cover${review ? ' shrink-0' : ''}`}
      onError={() => setFailed(true)}
    />
  );
}
