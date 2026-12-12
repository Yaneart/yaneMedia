import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type ComponentType } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { createPublicProfilePath, routePaths } from '@/app/router/routes';
import { loadPublicProfilePage } from '@/app/router/socialRouteLoaders';
import { useAuth } from '@/entities/auth';
import { AdminHeart, type PrivateProfile } from '@/entities/profile';
import { privateProfileQueryOptions, profileSettingsQueryOptions } from '@/features/social-data';
import {
  createSocialLoginSearch,
  describeSocialAccessError,
  useRestoreSocialAction,
} from '@/features/social-access';
import { ThemeToggle } from '@/features/theme';
import {
  ArrowRightIcon,
  CommentIcon,
  ErrorState,
  Feedback,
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
import { getProfileCountHint, isGeneratedProfileHandle } from '../model/profilePresentation';
import { ModerationInbox } from './ModerationInbox';
import { ProfileAvatarEditor, type AvatarFeedback } from './ProfileAvatarEditor';
import { ProfileEditForm } from './ProfileEditForm';
import { KidsPinSettings } from './KidsPinSettings';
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
    <nav aria-label="Разделы аккаунта" className="grid gap-2 sm:grid-cols-2">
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

function PrivateProfileView({
  accountKey,
  canManagePlaybackAds,
  profile,
  settings,
}: {
  accountKey: string;
  canManagePlaybackAds: boolean;
  profile: PrivateProfile;
  settings: import('@/entities/profile').ProfileSettings;
}) {
  const [avatarMessage, setAvatarMessage] = useState<AvatarFeedback | null>(null);
  const hasGeneratedHandle = isGeneratedProfileHandle(profile.handle);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRestoreSocialAction('profile', () => headingRef.current?.focus());

  return (
    <AccountSurface>
      <header className="rounded-card border border-context-border/80 bg-surface/35 p-3 sm:p-4 wide:p-5">
        <div className="grid items-center gap-4 sm:grid-cols-[160px_minmax(0,1fr)] lg:grid-cols-[160px_minmax(0,1fr)_auto] wide:grid-cols-[calc(var(--spacing)*52)_minmax(0,1fr)_auto] wide:gap-6">
          <div className="grid gap-2">
            <ProfileAvatarEditor
              accountKey={accountKey}
              profile={profile}
              setMessage={setAvatarMessage}
            />
            {avatarMessage?.tone === 'success' && (
              <Feedback tone="success" compact>
                {avatarMessage.text}
              </Feedback>
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-pill border border-context-border bg-watermark/10 px-3 py-1 text-caption font-semibold tracking-wide text-accent-text uppercase">
                yaneMedia · Личный кабинет
              </span>
            </div>
            <h1
              ref={headingRef}
              data-page-heading
              tabIndex={-1}
              className="mt-2 break-words text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl xl:text-4xl wide:text-5xl"
            >
              {profile.displayName}
              <AdminHeart isAdmin={profile.isAdmin} />
            </h1>
            {hasGeneratedHandle ? (
              <div className="mt-3 w-fit max-w-full rounded-control border border-context-border bg-surface/50 px-3 py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-semibold text-text-primary">Адрес профиля</span>
                  <span className="rounded-pill bg-surface-elevated px-2 py-0.5 text-xs text-text-secondary">
                    назначен автоматически
                  </span>
                </div>
                <p className="mt-1 break-all text-caption text-text-secondary">@{profile.handle}</p>
              </div>
            ) : (
              <p className="mt-1 break-all text-base text-text-secondary">@{profile.handle}</p>
            )}
            {profile.bio && (
              <p className="mt-2 line-clamp-2 max-w-2xl whitespace-pre-line text-sm text-text-secondary">
                {profile.bio}
              </p>
            )}
          </div>
          <Link
            to={createPublicProfilePath(profile.handle)}
            className="group inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-context-border bg-surface/50 px-4 text-sm font-semibold text-text-primary shadow-sm transition-colors hover:border-watermark/60 hover:bg-watermark/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/30 sm:col-span-2 sm:justify-self-start lg:col-span-1 lg:justify-self-end wide:min-h-13"
            onFocus={loadPublicProfilePage}
            onPointerEnter={loadPublicProfilePage}
            onPointerDown={(event) => {
              if (event.pointerType === 'touch') void loadPublicProfilePage();
            }}
          >
            <ProfileIcon aria-hidden="true" className="size-5 text-accent-text" />
            Публичная страница
            <ArrowRightIcon
              aria-hidden="true"
              className="size-4 transition-transform group-hover:translate-x-0.5"
            />
          </Link>
          {avatarMessage?.tone === 'error' && (
            <Feedback tone="error" className="sm:col-span-full">
              {avatarMessage.text}
            </Feedback>
          )}
        </div>
      </header>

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

      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(320px,2fr)] wide:gap-5">
        <div className="grid min-w-0 gap-3 wide:gap-5">
          <ProfileEditForm
            key={accountKey}
            accountKey={accountKey}
            profile={profile}
            settings={settings}
          />
          <section
            aria-labelledby="profile-activity-heading"
            className="rounded-card border border-border bg-surface/40 p-3 sm:p-4 xl:p-5 wide:p-6"
          >
            <h2 id="profile-activity-heading" className="text-heading text-text-primary">
              Ваша активность
            </h2>
            <dl className="mt-3 grid gap-2 sm:grid-cols-3">
              <CountCard count={profile.counts.ratings} label="Оценки" icon={StarIcon} />
              <CountCard count={profile.counts.reviews} label="Рецензии" icon={ProfileIcon} />
              <CountCard count={profile.counts.comments} label="Комментарии" icon={CommentIcon} />
            </dl>
          </section>
        </div>

        <aside className="grid min-w-0 gap-3 wide:gap-5">
          <KidsPinSettings key={accountKey} accountKey={accountKey} />
          <ReleaseNotificationSettings key={accountKey} accountKey={accountKey} />
          <section
            aria-labelledby="profile-account-heading"
            className="rounded-card border border-border bg-surface/40 p-3 wide:p-5"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-caption font-semibold tracking-wider text-accent-text uppercase">
                  Безопасность
                </p>
                <h2 id="profile-account-heading" className="mt-1 text-heading text-text-primary">
                  Ваш аккаунт
                </h2>
              </div>
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-watermark/10 text-accent-text">
                <ShieldIcon aria-hidden="true" className="size-5" />
              </span>
            </div>
            <div className="mt-3 rounded-control border border-border bg-surface-elevated/55 p-2.5">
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
              className="mt-4 inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-accent-text hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/30"
            >
              <ShieldIcon aria-hidden="true" className="size-4" />
              Сменить пароль
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
          </section>

          <section
            aria-labelledby="profile-shortcuts-heading"
            className="rounded-card border border-border bg-surface/40 p-3 wide:p-5"
          >
            <h2 id="profile-shortcuts-heading" className="text-heading text-text-primary">
              Быстрые переходы
            </h2>
            <div className="mt-4">
              <ProfileNavigation canManagePlaybackAds={canManagePlaybackAds} />
            </div>
          </section>
        </aside>
      </div>
    </AccountSurface>
  );
}

export function ProfilePage() {
  const { state, refresh } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const accountKey = state.status === 'authenticated' ? state.user.email : '';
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
      key={accountKey}
      accountKey={accountKey}
      canManagePlaybackAds={state.user.canManagePlaybackAds === true}
      profile={query.data}
      settings={settingsQuery.data}
    />
  );
}
