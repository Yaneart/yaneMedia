import { Link, useSearchParams } from 'react-router';
import { routePaths } from '@/app/router/routes';
import { useAuth } from '@/entities/auth';
import { createSocialLoginSearch } from '@/features/social-access';
import {
  Button,
  CommentIcon,
  Feedback,
  HistoryIcon,
  LoadingState,
  MoviesIcon,
  ProfileIcon,
  ShieldIcon,
} from '@/shared';
import { LeftIcon } from '@/shared/ui/Icons';
import { PlaybackAdsSettings } from '@/pages/profile/ui/PlaybackAdsSettings';
import { AdminModeration } from './AdminModeration';
import { AdminUsers } from './AdminUsers';
import { AdminHistory } from './AdminHistory';
import { adminLinkFocusClass, panelClass } from '../model/adminWorkspace';

const sections = {
  reports: { label: 'Жалобы', icon: CommentIcon },
  hidden: { label: 'Скрытые публикации', icon: ShieldIcon },
  users: { label: 'Пользователи', icon: ProfileIcon },
  history: { label: 'Журнал', icon: HistoryIcon },
  ads: { label: 'Реклама', icon: MoviesIcon },
} as const;

export function AdminPage() {
  const { state, refresh } = useAuth();
  const [params] = useSearchParams();
  const requested = params.get('tab');
  const tab =
    requested && Object.hasOwn(sections, requested)
      ? (requested as keyof typeof sections)
      : 'reports';
  if (state.status === 'loading') return <LoadingState label="Проверяем доступ…" />;
  if (state.status === 'error')
    return (
      <Feedback
        tone="error"
        actions={
          <Button variant="ghost" onClick={() => void refresh()}>
            Повторить
          </Button>
        }
      >
        Не удалось проверить доступ к админке.
      </Feedback>
    );
  if (state.status === 'guest')
    return (
      <Feedback
        actions={
          <Link
            className="font-semibold text-accent-text underline"
            to={{
              pathname: routePaths.login,
              search: createSocialLoginSearch(routePaths.admin + (params.size ? `?${params}` : '')),
            }}
          >
            Войти
          </Link>
        }
      >
        Войдите, чтобы открыть админку.
      </Feedback>
    );
  if (!state.user.canManagePlaybackAds)
    return <Feedback tone="error">Доступ к админке есть только у администраторов.</Feedback>;

  const accountKey = state.user.email;
  return (
    <div key={accountKey} className="profile-page-layout mx-auto space-y-4 wide:space-y-5">
      <header className={panelClass}>
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-watermark/15 text-accent-text sm:size-12">
              <ShieldIcon aria-hidden="true" className="size-5 sm:size-6" />
            </span>
            <h1
              data-page-heading
              tabIndex={-1}
              className="text-xl font-semibold tracking-tight text-text-primary min-[380px]:text-2xl sm:text-3xl"
            >
              Админка
            </h1>
          </div>
          <Link
            to={routePaths.profile}
            className="inline-flex min-h-11 items-center gap-1 rounded-control border border-context-border bg-surface/50 px-2 text-sm font-semibold sm:px-3 text-text-primary hover:bg-watermark/20 focus-visible:ring-2 focus-visible:ring-action/30 focus-visible:outline-none"
          >
            <LeftIcon aria-hidden="true" className="size-5 text-accent-text" />В профиль
          </Link>
        </div>
        <nav
          aria-label="Разделы админки"
          className="grid grid-cols-2 gap-1 rounded-control border border-context-border bg-control/65 p-1 sm:grid-cols-5 sm:gap-1.5"
        >
          {Object.entries(sections).map(([value, { label, icon: Icon }]) => (
            <Link
              key={value}
              to={value === 'reports' ? routePaths.admin : `?tab=${value}`}
              aria-current={tab === value ? 'page' : undefined}
              className={`flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-control border border-transparent px-1.5 py-1.5 text-center text-xs font-semibold text-text-secondary hover:bg-interactive-hover hover:text-text-primary aria-[current=page]:border-context-border aria-[current=page]:bg-watermark/20 aria-[current=page]:text-accent-text max-sm:last:col-span-2 sm:flex-col lg:flex-row lg:gap-2 lg:text-sm ${adminLinkFocusClass}`}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0 sm:size-5" />
              {label}
            </Link>
          ))}
        </nav>
      </header>
      {tab === 'reports' && (
        <AdminModeration key="reports" mode="reports" accountKey={accountKey} />
      )}
      {tab === 'hidden' && <AdminModeration key="hidden" mode="hidden" accountKey={accountKey} />}
      {tab === 'users' && <AdminUsers accountKey={accountKey} />}
      {tab === 'history' && <AdminHistory accountKey={accountKey} />}
      {tab === 'ads' && <PlaybackAdsSettings accountKey={accountKey} />}
    </div>
  );
}
