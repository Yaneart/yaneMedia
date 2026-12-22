import { RightIcon } from '@/shared/ui/Icons';
import GroupIcon from '@mingcute/react/core-regular/group';
import { routePaths } from '@/shared/routing/routes';
import { SponsorBadge } from '@/entities/profile/ui/SponsorBadge';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { getAuthAccountKey, logout, useAuth } from '@/entities/auth';
import { AdminHeart } from '@/entities/profile';
import {
  stopTorrentSession,
  torrentSessionQueryKeys,
  type TorrentSession,
} from '@/entities/torrent-session';
import { SocialLoginLink } from '@/features/social-access';
import { privateProfileQueryOptions } from '@/features/social-data';
import { usePlaybackSession } from '@/features/playback-session';
import { Feedback, Button, ExitIcon, Popover, ProfileIcon, YaneMark } from '@/shared';
import { ApiClientError } from '@/shared/api';

type AccountControlProps = {
  profilePath: string;
  placement?: 'top' | 'bottom';
};

const triggerClassName = [
  'relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-control',
  'border border-navigation-border bg-background text-text-primary',
  'transition-[background-color,border-color,color,transform] duration-200 ease-out',
  'hover:border-watermark/70 hover:bg-navigation-active active:scale-95',
  'aria-expanded:border-action/40 aria-expanded:bg-navigation-active aria-expanded:text-navigation-active-text',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/30',
  'motion-reduce:transform-none motion-reduce:transition-none',
].join(' ');

export function AccountControl({ profilePath, placement = 'bottom' }: AccountControlProps) {
  const queryClient = useQueryClient();
  const { state, setGuest, refresh } = useAuth();
  const { prepareForLogout } = usePlaybackSession();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const accountKey = state.status === 'authenticated' ? getAuthAccountKey(state.user) : '';
  const profileQuery = useQuery({
    ...privateProfileQueryOptions(accountKey),
    enabled: state.status === 'authenticated',
  });
  const [hasAvatarError, setHasAvatarError] = useState(false);
  const avatarUrl = profileQuery.data?.avatarUrl ?? null;

  useEffect(() => setHasAvatarError(false), [avatarUrl]);

  const handleLogout = async () => {
    if (isLoggingOut) return;

    setIsLoggingOut(true);
    setLogoutError(null);

    try {
      await prepareForLogout();
      const knownSessions = queryClient.getQueriesData<TorrentSession | null>({
        queryKey: torrentSessionQueryKeys.root(accountKey),
      });
      const sessionIds = new Set(
        knownSessions.map(([, session]) => session?.id).filter((id): id is string => !!id),
      );
      await Promise.allSettled(
        [...sessionIds].map((id) => stopTorrentSession(id, AbortSignal.timeout(5_000))),
      );
      await logout();
      setGuest();
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.status === 401) {
        setGuest();
      } else {
        setLogoutError('Не удалось выйти. Попробуйте ещё раз.');
      }
    } finally {
      setIsLoggingOut(false);
    }
  };

  if (state.status === 'loading') {
    return (
      <button
        type="button"
        className={triggerClassName}
        aria-label="Проверяем сессию"
        aria-busy="true"
        disabled
      >
        <ProfileIcon className="size-5 animate-pulse motion-reduce:animate-none" />
      </button>
    );
  }

  if (state.status === 'guest') {
    return (
      <SocialLoginLink
        intent="profile"
        returnTo={profilePath}
        ariaLabel="Войти и открыть личный профиль"
        className={triggerClassName}
      >
        <ProfileIcon className="size-5" />
      </SocialLoginLink>
    );
  }

  return (
    <Popover
      trigger={
        avatarUrl && !hasAvatarError ? (
          <img
            src={avatarUrl}
            alt=""
            className="size-full object-cover"
            onError={() => setHasAvatarError(true)}
          />
        ) : (
          <ProfileIcon className="size-5" />
        )
      }
      triggerLabel={
        state.status === 'authenticated'
          ? `Аккаунт: ${state.user.displayName}`
          : 'Ошибка проверки сессии'
      }
      triggerSize="custom"
      triggerVariant="bare"
      triggerClassName={triggerClassName}
      align="end"
      side={placement}
      panelClassName={[
        'w-68 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 starting:translate-y-1',
        'max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto',
        'rounded-card bg-popover p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
      ].join(' ')}
    >
      {(closePopover) => (
        <div className={state.status === 'error' ? 'flex flex-col gap-3 p-2' : 'flex flex-col'}>
          {state.status === 'error' ? (
            <Feedback
              tone="error"
              actions={
                <Button size="small" variant="secondary" onClick={() => void refresh()}>
                  Повторить
                </Button>
              }
            >
              Не удалось проверить сессию.
            </Feedback>
          ) : (
            <>
              <div className="relative isolate flex min-w-0 items-center gap-3 overflow-hidden rounded-overlay bg-linear-to-br from-watermark/20 to-watermark/5 p-3">
                <YaneMark className="pointer-events-none absolute -right-5 -top-4 -z-10 size-28 rotate-[138deg] text-watermark opacity-15" />
                <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-full bg-popover ring-2 ring-popover text-accent-text">
                  {avatarUrl && !hasAvatarError ? (
                    <img
                      src={avatarUrl}
                      alt=""
                      className="size-full object-cover"
                      onError={() => setHasAvatarError(true)}
                    />
                  ) : (
                    <ProfileIcon aria-hidden="true" className="size-5" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="flex items-center font-semibold text-text-primary">
                    <span className="truncate" data-hint={state.user.displayName}>
                      {state.user.displayName}
                    </span>
                    <AdminHeart isAdmin={profileQuery.data?.isAdmin} />
                    {profileQuery.data?.isSponsor && (
                      <span className="ml-1 inline-flex shrink-0 [&_svg]:size-5">
                        <SponsorBadge />
                      </span>
                    )}
                  </p>
                  {profileQuery.data?.handle && (
                    <p className="truncate text-sm text-text-secondary">
                      @{profileQuery.data.handle}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-2">
                {[
                  { to: profilePath, label: 'Личный профиль', Icon: ProfileIcon },
                  { to: routePaths.friends, label: 'Друзья', Icon: GroupIcon },
                ].map(({ to, label, Icon }) => (
                  <Link
                    key={to}
                    to={to}
                    onClick={closePopover}
                    className="flex min-h-11 items-center gap-3 rounded-control px-3 text-sm font-semibold transition-colors hover:bg-watermark/10 hover:text-accent-text focus-visible:outline-action"
                  >
                    <Icon aria-hidden="true" className="size-5" />
                    {label}
                    <RightIcon aria-hidden="true" className="ml-auto size-5 text-text-secondary" />
                  </Link>
                ))}
              </div>
              <div className="my-1 h-px bg-border mx-2" />

              <Button
                variant="bare"
                size="custom"
                className="min-h-11 w-full justify-start! gap-3 px-3 text-sm text-text-secondary hover:bg-error/10 hover:text-error focus-visible:ring-action/30"
                disabled={isLoggingOut}
                onClick={handleLogout}
              >
                <ExitIcon aria-hidden="true" className="size-5 shrink-0" />
                {isLoggingOut ? 'Выходим…' : 'Выйти'}
              </Button>

              {logoutError && (
                <Feedback tone="error" className="mt-1">
                  {logoutError}
                </Feedback>
              )}
            </>
          )}
        </div>
      )}
    </Popover>
  );
}
