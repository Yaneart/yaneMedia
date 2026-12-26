import { SERVER_TORRENT_ENABLED } from '@/shared/config/serverTorrent';
import { RoomLink } from '@/features/rooms/RoomInvites';
import { useRooms } from '@/features/rooms/useRooms';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { routePaths } from '@/shared/routing/routes';
import {
  mobileNavigationItems,
  primaryNavigationItems,
  secondaryNavigationItems,
} from '../router/navigation';
import { preloadAnimePage, preloadMoviesPage, preloadSeriesPage } from '../router/lazyPages';
import { DesktopNavigation } from '@/widgets/desktop-navigation';
import { MobileNavigation } from '@/widgets/mobile-navigation';
import { MobileHeader } from '@/widgets/mobile-header';
import { AppShellWatermarks } from './AppShellWatermarks';
import { ScrollRestorationProvider, useAppScrollRestoration } from '@/features/scroll-restoration';
import { mediaCatalogQueryOptions } from '@/widgets/media-catalog';
import { useQueryClient } from '@tanstack/react-query';
import type { MediaType } from '@/entities/media';
import { Button, Feedback, mainContentId } from '@/shared';
import { useFavorites } from '@/features/favorite';
import { claimIntentPrefetch } from '@/shared/lib/intentPrefetch';
import { type MouseEvent, useRef, useState } from 'react';
import { CompanionDialog, useCompanionConnection } from '@/features/companion';
import { SupportDialog, type SupportSource } from './support/SupportDialog';
import { SupportCard } from './support/SupportCard';
import { shouldShowSupport } from './support/supportStorage';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import {
  LiveSocketContext,
  WatchTargetContext,
  WatchingContext,
} from '@/features/friends/WatchingContext';
import { useFriendInbox, useFriendsLive } from '@/features/friends/useFriends';
import { NotificationToasts } from '@/features/release-notifications/NotificationToasts';
import { ReleaseNotificationBell } from '@/features/release-notifications/ReleaseNotificationBell';
import { ReleaseNotificationsPanel } from '@/features/release-notifications/ReleaseNotificationsPanel';
import { useCommentReplies } from '@/features/release-notifications/useCommentReplies';
import { useReleaseInbox } from '@/features/release-notifications/useReleaseInbox';
import { kidsFeedQuery } from '@/pages/kids/kidsApi';
import { useKidsTransition } from '@/pages/kids/useKidsTransition';

const catalogTypeByPath: Partial<Record<string, MediaType>> = {
  [routePaths.movies]: 'movie',
  [routePaths.series]: 'series',
  [routePaths.anime]: 'anime',
};

const catalogPageLoaderByPath: Partial<Record<string, () => Promise<unknown>>> = {
  [routePaths.movies]: preloadMoviesPage,
  [routePaths.series]: preloadSeriesPage,
  [routePaths.anime]: preloadAnimePage,
};

const mediaListPaths = new Set<string>([
  ...Object.keys(catalogTypeByPath),
  routePaths.search,
  routePaths.releases,
  routePaths.schedule,
  routePaths.editorialPicks,
  routePaths.favorites,
  routePaths.history,
]);

export function AppShell() {
  const { pathname, hash } = useLocation();
  const isMediaListPage = mediaListPaths.has(pathname.replace(/\/+$/, '').toLowerCase());
  const queryClient = useQueryClient();
  const transitionToKids = useKidsTransition(routePaths.kids);
  const prefetchedCatalogPathsRef = useRef(new Set<string>());
  const favorites = useFavorites();
  const { state: auth } = useAuth();
  const accountKey = auth.status === 'authenticated' ? getAuthAccountKey(auth.user) : '';
  const inbox = useReleaseInbox(accountKey);
  const replies = useCommentReplies(accountKey);
  const replyCount = replies.inbox.data?.count ?? 0;
  const friends = useFriendInbox();
  const [watching, setWatching] = useState<string>();
  const [target, setTarget] = useState<string>();
  const getSocket = useFriendsLive(
    accountKey,
    friends.data?.shareWatching ? watching : undefined,
    target,
  );
  const rooms = useRooms();
  const requests = rooms.data?.requests ?? [];
  const invitations = rooms.data?.invitations ?? [];
  const unreadFriends = friends.data?.items.filter((item) => !item.read) ?? [];
  const [notificationsAccount, setNotificationsAccount] = useState('');
  if (notificationsAccount && notificationsAccount !== accountKey) setNotificationsAccount('');
  const navigate = useNavigate();
  const linkedInbox = hash === '#notifications';
  const notificationsOpen = Boolean(
    accountKey && (linkedInbox || notificationsAccount === accountKey),
  );
  const firstInboxPage = inbox.data?.pages[0];
  const latestDelivery = firstInboxPage?.latestDelivery;
  const bellProps = {
    count:
      (firstInboxPage?.unreadCount ?? 0) +
      replyCount +
      unreadFriends.length +
      invitations.length +
      requests.length,
    latestId:
      latestDelivery || replyCount || unreadFriends.length || invitations.length || requests.length
        ? [
            latestDelivery?.id,
            latestDelivery?.createdAt,
            replies.inbox.data?.items[0]?.commentId,
            unreadFriends[0]?.id,
            invitations[0]?.invitationId,
            requests[0]?.id,
          ].join('/')
        : firstInboxPage && null,
    expanded: notificationsOpen,
    onClick: () => {
      setNotificationsAccount(accountKey);
      if (!SERVER_TORRENT_ENABLED && rooms.isStale) void rooms.refetch();
      void replies.inbox.refetch();
      if (friends.isStale) void friends.refetch();
      if (inbox.isStale) void inbox.refetch();
    },
  };
  const companion = useCompanionConnection();
  const [companionOpen, setCompanionOpen] = useState(false);
  const supportCardRef = useRef<HTMLButtonElement>(null);
  const [supportSource, setSupportSource] = useState<SupportSource | null>(() =>
    !linkedInbox && !hash.startsWith('#join=') && shouldShowSupport() ? 'first-visit' : null,
  );

  const { cancelPendingRestoration, contentRef, mainRef, rowScrollRestoration, saveMainPosition } =
    useAppScrollRestoration();

  const isHomePage = pathname === routePaths.home;
  const prefetchCatalog = (path: string) => {
    if (path === routePaths.kids) {
      void queryClient.prefetchQuery({ ...kidsFeedQuery, retry: false });
      return;
    }

    const type = catalogTypeByPath[path];
    const preloadPage = catalogPageLoaderByPath[path];

    if (type && claimIntentPrefetch(prefetchedCatalogPathsRef.current, path)) {
      if (preloadPage) {
        void preloadPage().catch(() => undefined);
      }

      void queryClient.prefetchInfiniteQuery({
        ...mediaCatalogQueryOptions(type),
        retry: false,
      });
    }
  };
  const onNavigationClick = (event: MouseEvent<HTMLAnchorElement>, path: string) => {
    if (path === routePaths.kids) transitionToKids(event);
  };

  return (
    <div className="relative isolate flex h-dvh overflow-hidden bg-background wide:wide-screen-scale">
      {!SERVER_TORRENT_ENABLED && <RoomLink authenticated={!!accountKey} />}
      {accountKey && (
        <NotificationToasts
          key={'toasts-' + accountKey}
          accountKey={accountKey}
          openInbox={bellProps.onClick}
        />
      )}
      {accountKey && (
        <ReleaseNotificationsPanel
          key={accountKey}
          inbox={inbox}
          replies={replies}
          friends={friends}
          open={notificationsOpen}
          onClose={() => {
            setNotificationsAccount('');
            if (linkedInbox) void navigate(pathname, { replace: true });
          }}
        />
      )}
      <SupportDialog
        source={supportSource}
        cardRef={supportCardRef}
        onClose={() => setSupportSource(null)}
      />
      <CompanionDialog
        connection={companion}
        open={companionOpen}
        onClose={() => setCompanionOpen(false)}
      />
      <div className="relative z-20 hidden lg:block">
        <AppShellWatermarks />
        <div className="relative z-10">
          <DesktopNavigation
            homePath={routePaths.home}
            profilePath={routePaths.profile}
            primaryItems={primaryNavigationItems}
            secondaryItems={secondaryNavigationItems}
            onItemIntent={prefetchCatalog}
            onItemClick={onNavigationClick}
            notifications={
              accountKey && <ReleaseNotificationBell key={accountKey} desktop {...bellProps} />
            }
            supportCard={
              <SupportCard
                ref={supportCardRef}
                open={supportSource !== null}
                onClick={() => setSupportSource('desktop')}
              />
            }
            onCompanionClick={() => setCompanionOpen(true)}
            companionOpen={companionOpen}
          />
        </div>
      </div>
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <AppShellWatermarks area="frame" />
        <div className="absolute inset-x-0 top-0 z-20 lg:hidden">
          <MobileHeader
            homePath={routePaths.home}
            searchPath={routePaths.search}
            favoritesPath={routePaths.favorites}
            historyPath={routePaths.history}
            profilePath={routePaths.profile}
            notifications={
              accountKey && <ReleaseNotificationBell key={accountKey} {...bellProps} />
            }
            onSupportClick={() => setSupportSource('mobile')}
            onCompanionClick={() => setCompanionOpen(true)}
          />
        </div>
        <main
          id={mainContentId}
          ref={mainRef}
          tabIndex={-1}
          className="relative z-10 min-h-0 flex-1 overflow-y-auto bg-[var(--theme-home-background)] p-page has-[.social-page]:p-0 has-[.social-page:not(.review-page-layout)]:bg-[color-mix(in_srgb,var(--theme-watermark)_50%,var(--theme-home-background))] has-[.review-page-layout]:bg-local has-[.review-page-layout]:bg-linear-to-br has-[.review-page-layout]:from-watermark/60 has-[.review-page-layout]:via-watermark/45 has-[.review-page-layout]:to-watermark/54 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:m-4 lg:ml-0 lg:rounded-card lg:shadow-surface"
          onKeyDownCapture={cancelPendingRestoration}
          onPointerDownCapture={cancelPendingRestoration}
          onScroll={saveMainPosition}
          onTouchStartCapture={cancelPendingRestoration}
          onWheelCapture={cancelPendingRestoration}
        >
          <ScrollRestorationProvider value={rowScrollRestoration}>
            <div
              ref={contentRef}
              className={[
                'pb-[calc(env(safe-area-inset-bottom)+4rem)] lg:pb-0',
                isHomePage ? '' : 'pt-[calc(env(safe-area-inset-top)+4rem)] lg:pt-0',
                isMediaListPage ? 'wide:media-list-layout' : '',
              ].join(' ')}
            >
              <WatchTargetContext value={setTarget}>
                <WatchingContext value={setWatching}>
                  <LiveSocketContext value={getSocket}>
                    <Outlet />
                  </LiveSocketContext>
                </WatchingContext>
              </WatchTargetContext>
            </div>
          </ScrollRestorationProvider>
        </main>
        {favorites.saveErrorMessage && (
          <Feedback
            tone="error"
            className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-30 mx-auto max-w-md shadow-overlay lg:inset-x-auto lg:right-8 lg:bottom-8 lg:w-[28rem] wide:w-120 wide:max-w-[calc(var(--spacing)*128)]"
            onDismiss={favorites.dismissSaveError}
            actions={
              <Button size="small" variant="secondary" onClick={favorites.retry}>
                Повторить
              </Button>
            }
          >
            {favorites.saveErrorMessage}
          </Feedback>
        )}
        <div className="absolute inset-x-0 bottom-0 z-20 bg-transparent px-1 lg:hidden">
          <MobileNavigation
            items={mobileNavigationItems}
            onItemIntent={prefetchCatalog}
            onItemClick={onNavigationClick}
          />
        </div>
      </div>
    </div>
  );
}
