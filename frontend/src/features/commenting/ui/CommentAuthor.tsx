import { Link } from 'react-router';
import { createPublicProfilePath } from '@/shared/routing/routes';
import { AdminHeart, AuthorAvatar } from '@/entities/profile';
import type { ReviewAuthor } from '@/entities/review';
import { ProfileIcon } from '@/shared';

export function CommentAuthor({ author }: { author: ReviewAuthor }) {
  if (author.state === 'deleted') {
    return (
      <span className="inline-flex min-w-0 items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 text-xs font-semibold text-accent-text">
          <ProfileIcon className="size-4 text-text-secondary" aria-hidden="true" />
        </span>
        <span className="truncate text-sm font-semibold text-text-primary">{author.label}</span>
      </span>
    );
  }

  return (
    <Link
      to={createPublicProfilePath(author.user.handle)}
      className="inline-flex min-w-0 items-center gap-2.5 rounded-control outline-none hover:text-accent-text focus-visible:ring-2 focus-visible:ring-action/20"
    >
      <AuthorAvatar key={author.user.avatarUrl} user={author.user} variant="comment" />
      <span className="min-w-0">
        <span className="flex items-baseline text-sm font-semibold text-text-primary hover:underline">
          <span className="truncate">{author.user.displayName}</span>
          <AdminHeart isAdmin={author.user.isAdmin} />
        </span>
        <span className="block truncate text-caption text-text-secondary">
          @{author.user.handle}
        </span>
      </span>
    </Link>
  );
}
