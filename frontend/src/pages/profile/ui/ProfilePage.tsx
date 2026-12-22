import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, type ComponentType } from 'react';
import { Link, useLocation, useNavigate, useSearchParams, useMatch } from 'react-router';

import { createPublicProfilePath, routePaths } from '@/shared/routing/routes';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import type { PrivateProfile } from '@/entities/profile';
import { ProfileHeader } from '@/entities/profile/ui/ProfileHeader';
import { useFriends } from '@/features/friends/useFriends';
import { FriendsPanel } from './FriendsPanel';
import { TelegramButton } from '@/features/auth-form';
import { privateProfileQueryOptions, profileSettingsQueryOptions } from '@/features/social-data';
import {
  createSocialLoginSearch,
  describeSocialAccessError,
  useRestoreSocialAction,
} from '@/features/social-access';
import { ThemeToggle } from '@/features/theme';
import {
  actionLink,
  ArrowRightIcon,
  Button,
  CommentIcon,
  ErrorState,
  FavoriteIcon,
  HistoryIcon,
  MailIcon,
  ProfileIcon,
  ShieldIcon,
  SocialPageSkeleton,
  StarIcon,
  AccountSurface,
  type IconProps,
} from '@/shared';
import {
  getProfileCountHint,
  getProfileInitial,
  isGeneratedProfileHandle,
} from '../model/profilePresentation';
import { ModerationInbox } from './ModerationInbox';
import { ProfileAvatarEditor } from './ProfileAvatarEditor';
import { ProfileEditForm } from './ProfileEditForm';
import { SponsorProfile } from './SponsorProfile';
import { KidsPinSettings } from './KidsPinSettings';
import { AddEmailForm } from './AddEmailForm';
import { ReleaseNotificationSettings } from '@/features/release-notifications/ReleaseNotificationSettings';

type ProfileLink = {
  title: string;
  to: string;
  icon: ComponentType<IconProps>;
};

const linkClassName = [
  'group flex min-h-12 items-center gap-2 rounded-control border border-border bg-surface-elevated/70 p-2 wide:min-h-14 wide:p-3',
  'transition-[background-color,border-color,box-shadow] hover:border-watermark/50 hover:bg-watermark/10',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20',
  'motion-reduce:transition-none',
].join(' ');

function CountCard({
  count,
  label,
  icon: Icon,
}: {
  count: number;
  label: string;
  icon: ComponentType<IconProps>;
}) {
  return (
    <div className="relative flex items-center justify-between gap-2 rounded-control border border-border bg-surface-elevated/65 p-2.5 sm:block wide:p-3">
      <dt className="flex items-center gap-2 text-caption text-text-secondary sm:pr-5">
        <Icon
          aria-hidden="true"
          className="size-4 shrink-0 text-accent-text sm:absolute sm:top-2.5 sm:right-2.5"
        />
        {label}
      </dt>
      <dd className="flex items-baseline gap-1.5 sm:mt-1">
        <span className="text-xl font-semibold tabular-nums text-text-primary">{count}</span>
        <span className="truncate text-caption text-text-secondary">
          {getProfileCountHint(count)}
        </span>
      </dd>
    </div>
  );
}

function ProfileNavigation({ canManagePlaybackAds }: { canManagePlaybackAds: boolean }) {
  const links: ProfileLink[] = [
    {
      title: 'Избранное',
      to: routePaths.favorites,
      icon: FavoriteIcon,
    },
    {
      title: 'История',
      to: routePaths.history,
      icon: HistoryIcon,
    },
  ];

  if (canManagePlaybackAds)
    links.unshift({ title: 'Админка', to: routePaths.admin, icon: ShieldIcon });

  return (
    <nav aria-label="Разделы аккаунта" className="grid content-center gap-2 sm:grid-cols-2">
      {links.map(({ title, to, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          className={
            to === routePaths.admin
              ? `${linkClassName} border-context-border bg-watermark/10 sm:col-span-2`
              : linkClassName
          }
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text transition-colors group-hover:bg-watermark/20">
            <Icon aria-hidden="true" className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-text-primary transition-colors group-hover:text-accent-text">
              {title}
            </span>
          </span>
          <ArrowRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-text-secondary transition-[transform,color] group-hover:translate-x-0.5 group-hover:text-accent-text motion-reduce:transition-none"
          />
        </Link>
      ))}
    </nav>
  );
}

type ProfilePageProps = { preloadPublicProfile: () => void };

function PrivateProfileView({
  preloadPublicProfile,
  accountKey,
  canManagePlaybackAds,
  profile,
  settings,
}: ProfilePageProps & {
  accountKey: string;
  canManagePlaybackAds: boolean;
  profile: PrivateProfile;
  settings: import('@/entities/profile').ProfileSettings;
}) {
  const hasGeneratedHandle = isGeneratedProfileHandle(profile.handle);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const friendsRoute = useMatch(routePaths.friends);
  const watchlistRoute = useMatch(routePaths.watchlist);
  const editTarget = search.get('edit');
  const editing = editTarget === 'profile';
  const editButtonRef = useRef<HTMLButtonElement>(null);

  function focusEditor() {
    document.getElementById('profile-settings-heading')?.focus();
  }

  useEffect(() => {
    if (editing) focusEditor();
  }, [editing]);

  function openEditor() {
    if (editing) {
      focusEditor();
      return;
    }
    const next = new URLSearchParams(search);
    next.delete('tab');
    next.delete('list');
    next.delete('with');
    next.set('edit', 'profile');
    void navigate(
      { pathname: routePaths.profile, search: next.toString() },
      { replace: true, preventScrollReset: true },
    );
  }

  function clearEditTarget() {
    const next = new URLSearchParams(search);
    next.delete('edit');
    setSearch(next, { replace: true, preventScrollReset: true });
  }
  useRestoreSocialAction('profile', () => headingRef.current?.focus());
  const incoming = useFriends().data?.filter((p) => p.status === 'incoming').length ?? 0;
  const friendsOpen =
    !editing && !!(friendsRoute || watchlistRoute || search.get('tab') === 'friends');

  const tabs = (
    <nav
      aria-label="Вкладки профиля"
      className="flex gap-1 rounded-overlay border border-context-border bg-surface/80 p-1 sm:mx-6 sm:my-3 sm:w-fit"
    >
      {[
        { label: 'Профиль', to: routePaths.profile, active: !friendsOpen },
        { label: 'Друзья', to: routePaths.friends, active: friendsOpen },
      ].map(({ label, to, active }) => (
        <Link
          key={label}
          preventScrollReset
          to={to}
          aria-current={active ? 'page' : undefined}
          className="inline-flex min-h-11 flex-1 justify-center items-center gap-2 rounded-control transition-colors sm:flex-none px-3 text-sm font-semibold text-text-secondary hover:bg-watermark/10 focus-visible:outline-2 focus-visible:outline-action aria-[current=page]:bg-action aria-[current=page]:text-action-text"
        >
          {label}
          {label === 'Друзья' && incoming > 0 && (
            <span
              aria-label={incoming + ' входящих заявок'}
              className="rounded-full bg-watermark/25 px-2 py-0.5 text-xs tabular-nums"
            >
              {incoming}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
  return (
    <AccountSurface>
      <ProfileHeader
        navigation={!editing && tabs}
        compact={editing}
        profile={profile}
        initial={getProfileInitial(profile.displayName, profile.handle)}
        headingRef={headingRef}
        handleHint={hasGeneratedHandle ? 'Назначен автоматически' : undefined}
        sponsorStatus={
          profile.isSponsor && (
            <SponsorProfile
              accountKey={accountKey}
              profile={profile}
              legacyOpen={editTarget === 'frame'}
              onCloseLegacy={clearEditTarget}
            />
          )
        }
        avatarAction={<ProfileAvatarEditor accountKey={accountKey} profile={profile} />}
        actions={
          <>
            <Button
              ref={editButtonRef}
              size="medium"
              aria-expanded={editing}
              aria-controls={editing ? 'profile-edit' : undefined}
              onClick={openEditor}
            >
              Редактировать
            </Button>
            <Link
              to={createPublicProfilePath(profile.handle)}
              className={actionLink.subtle}
              onFocus={preloadPublicProfile}
              onPointerEnter={preloadPublicProfile}
            >
              Как видят другие
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
          </>
        }
      >
        {!editing && (
          <dl aria-label="Ваша активность" className="grid gap-2 sm:grid-cols-3">
            <CountCard count={profile.counts.ratings} label="Оценки" icon={StarIcon} />
            <CountCard count={profile.counts.reviews} label="Рецензии" icon={ProfileIcon} />
            <CountCard count={profile.counts.comments} label="Комментарии" icon={CommentIcon} />
          </dl>
        )}
      </ProfileHeader>
      {friendsOpen ? (
        <FriendsPanel profile={profile} />
      ) : (
        <>
          <section
            aria-labelledby="profile-appearance-heading"
            className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface/40 p-3 lg:hidden"
          >
            <h2 id="profile-appearance-heading" className="text-heading text-text-primary">
              Внешний вид
            </h2>
            <ThemeToggle />
          </section>

          <ModerationInbox key={accountKey} accountKey={accountKey} />

          <div
            className={`grid gap-3 wide:gap-5 ${editing ? 'xl:grid-cols-[minmax(0,3fr)_minmax(320px,2fr)]' : 'xl:grid-cols-2'}`}
          >
            {editing ? (
              <ProfileEditForm
                accountKey={accountKey}
                profile={profile}
                settings={settings}
                onClose={() => {
                  clearEditTarget();
                  editButtonRef.current?.focus();
                }}
              />
            ) : (
              <section
                aria-labelledby="profile-shortcuts-heading"
                className="grid min-w-0 grid-rows-[auto_1fr] gap-3 rounded-card border border-border bg-surface/40 p-3 sm:p-4 wide:p-5"
              >
                <h2
                  id="profile-shortcuts-heading"
                  className="flex min-h-9 items-center text-heading text-text-primary"
                >
                  Моя библиотека
                </h2>
                <ProfileNavigation canManagePlaybackAds={canManagePlaybackAds} />
              </section>
            )}
            <div className={editing ? 'grid min-w-0 gap-3 wide:gap-5' : 'contents'}>
              <KidsPinSettings accountKey={accountKey} hasPassword={Boolean(profile.email)} />
              <ProfileAccount profile={profile} />
              <ReleaseNotificationSettings accountKey={accountKey} />
            </div>
          </div>
        </>
      )}
    </AccountSurface>
  );
}

function ProfileAccount({ profile }: { profile: PrivateProfile }) {
  return (
    <section
      aria-labelledby="profile-account-heading"
      className="grid min-w-0 content-start gap-3 rounded-card border border-border bg-surface/40 p-3 sm:p-4 wide:p-5"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="profile-account-heading" className="text-heading text-text-primary">
          Ваш аккаунт
        </h2>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text">
          <ShieldIcon aria-hidden="true" className="size-5" />
        </span>
      </div>
      <div className="grid content-center gap-2">
        {profile.email ? (
          <>
            <div className="rounded-control border border-border bg-surface-elevated/55 p-2.5">
              <div className="flex min-w-0 items-start gap-3">
                <MailIcon
                  aria-hidden="true"
                  className="mt-0.5 size-5 shrink-0 text-text-secondary"
                />
                <div className="min-w-0">
                  <p className="break-all text-sm font-semibold text-text-primary">
                    {profile.email}
                  </p>
                </div>
              </div>
              <p className="mt-2 flex items-center gap-2 text-caption text-text-secondary">
                <span
                  className={`size-2 rounded-full ${profile.emailVerified ? 'bg-success' : 'bg-error'}`}
                />
                {profile.emailVerified ? 'Email подтверждён' : 'Email не подтверждён'}
              </p>
            </div>
            <Link
              to={routePaths.forgotPassword}
              className={`${actionLink.text} justify-self-start`}
            >
              <ShieldIcon aria-hidden="true" className="size-4" />
              Сменить пароль
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
          </>
        ) : (
          <AddEmailForm />
        )}
        <TelegramButton mode="link" linked={profile.telegramLinked} />
      </div>
    </section>
  );
}

export function ProfilePage({ preloadPublicProfile }: ProfilePageProps) {
  const { state, refresh } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const accountKey = state.status === 'authenticated' ? getAuthAccountKey(state.user) : '';
  const query = useQuery({
    ...privateProfileQueryOptions(accountKey),
    enabled: state.status === 'authenticated',
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
  });
  const settingsQuery = useQuery({
    ...profileSettingsQueryOptions(accountKey),
    enabled: state.status === 'authenticated',
  });

  if (state.status === 'loading') return <SocialPageSkeleton variant="private-profile" />;

  if (state.status === 'error') {
    return (
      <ErrorState
        variant="page"
        title="Не удалось проверить сессию"
        onRetry={() => void refresh()}
      />
    );
  }

  if (state.status === 'guest') {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    return (
      <ErrorState
        variant="page"
        tone="accent"
        eyebrow="Личная страница"
        visualCode="@"
        visualLabel="Нужен вход"
        title="Войдите, чтобы открыть профиль"
        description="Настройки профиля и приватные данные доступны только владельцу аккаунта."
        onRetry={() =>
          void navigate(`${routePaths.login}${createSocialLoginSearch(returnTo, 'profile')}`)
        }
        retryLabel="Войти"
      />
    );
  }

  if (query.isPending || settingsQuery.isPending) {
    return <SocialPageSkeleton variant="private-profile" />;
  }
  if (query.isError || !query.data || settingsQuery.isError || !settingsQuery.data) {
    return (
      <ErrorState
        variant="page"
        title="Не удалось загрузить профиль"
        description={
          describeSocialAccessError(
            query.error ?? settingsQuery.error,
            'Данные аккаунта не были заменены локальной копией. Проверьте соединение и повторите запрос.',
          ).message
        }
        onRetry={() => {
          void query.refetch({ cancelRefetch: false });
          void settingsQuery.refetch({ cancelRefetch: false });
        }}
      />
    );
  }

  return (
    <PrivateProfileView
      preloadPublicProfile={preloadPublicProfile}
      key={accountKey}
      accountKey={accountKey}
      canManagePlaybackAds={state.user.canManagePlaybackAds === true}
      profile={query.data}
      settings={settingsQuery.data}
    />
  );
}
