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
  compact?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  handleHint?: string;
  detail?: string;
  sponsorStatus?: ReactNode;
  avatarAction?: ReactNode;
  actions?: ReactNode;
  navigation?: ReactNode;
  presence?: ReactNode;
  children?: ReactNode;
};

export function ProfileHeader({
  profile,
  initial,
  compact = false,
  headingRef,
  handleHint,
  detail,
  sponsorStatus,
  avatarAction,
  actions,
  navigation,
  presence,
  children,
}: Props) {
  return (
    <header className="relative overflow-hidden rounded-card border border-context-border bg-surface/75">
      {!compact && (
        <div className="h-22 border-b border-context-border/60 bg-linear-to-r from-watermark/30 via-watermark/15 to-surface-elevated sm:h-20" />
      )}
      <div
        className={`grid gap-3 px-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-5 sm:px-6 lg:grid-cols-[auto_minmax(0,1fr)_auto] wide:px-8 ${compact ? 'items-center py-3' : 'items-start pb-4 sm:pb-5'}`}
      >
        <div
          className={`relative justify-self-center text-4xl sm:justify-self-start ${compact ? 'size-20' : '-mt-14 size-28 sm:-mt-9 wide:size-32'}`}
        >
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
        <div className={`min-w-0 text-center sm:text-left ${compact ? '' : 'sm:pt-3'}`}>
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 sm:justify-start">
            <h1
              ref={headingRef}
              data-page-heading
              tabIndex={-1}
              className="min-w-0 wrap-anywhere text-2xl leading-tight font-bold tracking-tight text-text-primary sm:text-3xl wide:text-4xl"
            >
              {profile.displayName}
              <AdminHeart isAdmin={profile.isAdmin} />
            </h1>
            {presence}
            <p className="w-full break-all text-sm text-text-secondary order-last">
              @{profile.handle}
              {handleHint && <span className="ml-2 text-caption">{handleHint}</span>}
            </p>
            {profile.isSponsor && (sponsorStatus ?? <SponsorBadge />)}
          </div>
          {!compact && profile.bio && (
            <p className="mt-2 max-w-2xl whitespace-pre-line wrap-anywhere text-sm text-text-primary">
              {profile.bio}
            </p>
          )}
          {detail && <p className="mt-2 text-caption text-text-secondary">{detail}</p>}
        </div>
        {actions && (
          <div
            className={`grid gap-1 sm:col-start-2 sm:flex sm:flex-wrap sm:items-start sm:gap-2 lg:col-start-3 ${compact ? '' : 'lg:pt-4'}`}
          >
            {actions}
          </div>
        )}
        {children && (
          <div className="border-t border-context-border/60 pt-3 sm:col-span-full">{children}</div>
        )}
      </div>
      {navigation && (
        <div className={compact ? 'px-3 pb-3' : 'px-3 pb-3 sm:absolute sm:right-0 sm:top-0 sm:p-0'}>
          {navigation}
        </div>
      )}
    </header>
  );
}
