import type { ReactNode, Ref } from 'react';
import type { PublicProfile } from '../model/profile';
import { AdminHeart } from './AdminHeart';
import { AvatarFrame, AvatarImage } from './AvatarFrame';
import { SponsorBadge } from './SponsorBadge';

type Props = {
  profile: Pick<
    PublicProfile,
    'avatarUrl' | 'displayName' | 'handle' | 'bio' | 'isAdmin' | 'isSponsor' | 'avatarFrame'
  >;
  initial: string;
  headingRef?: Ref<HTMLHeadingElement>;
  handleHint?: string;
  detail?: string;
  sponsorStatus?: ReactNode;
  avatarAction?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
};

export function ProfileHeader({
  profile,
  initial,
  headingRef,
  handleHint,
  detail,
  sponsorStatus,
  avatarAction,
  actions,
  children,
}: Props) {
  return (
    <header className="overflow-hidden rounded-card border border-context-border bg-surface/75">
      <div className="h-22 border-b border-context-border/60 bg-linear-to-r from-watermark/30 via-watermark/15 to-surface-elevated sm:h-20" />
      <div className="grid items-start gap-3 px-4 pb-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-5 sm:px-6 sm:pb-5 lg:grid-cols-[auto_minmax(0,1fr)_auto] wide:px-8">
        <div className="relative -mt-14 size-28 justify-self-center text-4xl sm:-mt-9 sm:justify-self-start wide:size-32">
          <AvatarFrame frame={profile.avatarFrame}>
            <AvatarImage
              key={profile.avatarUrl}
              url={profile.avatarUrl}
              label={`Аватар ${profile.displayName}`}
              initial={initial}
            />
          </AvatarFrame>
          {avatarAction}
        </div>
        <div className="min-w-0 text-center sm:pt-3 sm:text-left">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 sm:justify-start">
            <h1
              ref={headingRef}
              data-page-heading
              tabIndex={-1}
              className="w-full min-w-0 wrap-anywhere text-2xl leading-tight font-bold tracking-tight text-text-primary sm:w-auto sm:text-3xl wide:text-4xl"
            >
              {profile.displayName}
              <AdminHeart isAdmin={profile.isAdmin} />
            </h1>
            <p className="w-full break-all text-sm text-text-secondary sm:order-last">
              @{profile.handle}
              {handleHint && <span className="ml-2 text-caption">{handleHint}</span>}
            </p>
            {profile.isSponsor && (sponsorStatus ?? <SponsorBadge />)}
          </div>
          {profile.bio && (
            <p className="mt-2 max-w-2xl whitespace-pre-line wrap-anywhere text-sm text-text-primary">
              {profile.bio}
            </p>
          )}
          {detail && <p className="mt-2 text-caption text-text-secondary">{detail}</p>}
        </div>
        {actions && (
          <div className="grid gap-1 sm:col-start-2 sm:flex sm:flex-wrap sm:items-start sm:gap-2 lg:col-start-3 lg:pt-4">
            {actions}
          </div>
        )}
        {children && (
          <div className="border-t border-context-border/60 pt-3 sm:col-span-full">{children}</div>
        )}
      </div>
    </header>
  );
}
