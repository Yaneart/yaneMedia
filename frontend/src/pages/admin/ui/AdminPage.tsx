import { Link, useSearchParams } from 'react-router';
import { routePaths } from '@/app/router/routes';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { createSocialLoginSearch } from '@/features/social-access';
import {
  Button,
  CommentIcon,
  Feedback,
  HistoryIcon,
  MoviesIcon,
  ProfileIcon,
  ShieldIcon,
} from '@/shared';
import { LeftIcon } from '@/shared/ui/Icons';
import { PlaybackAdsSettings } from '@/pages/profile/ui/PlaybackAdsSettings';
import { AdminModeration } from './AdminModeration';
import { AdminUsers } from './AdminUsers';
import { AdminProfileChangeRequests } from './AdminProfileChangeRequests';
import { AdminHistory } from './AdminHistory';
import { AdminPageSkeleton } from './AdminSkeletons';
import {
  adminLinkFocusClass,
  adminTabs,
  getAdminTab,
  workspaceClass,
  workspaceGridClass,
  workspaceHeaderClass,
  workspaceNavClass,
} from '../model/adminWorkspace';

const sections = {
  reports: { label: 'Жалобы', icon: CommentIcon },
  requests: { label: 'Заявки', icon: CommentIcon },
  hidden: { label: 'Скрытые публикации', icon: ShieldIcon },
  users: { label: 'Пользователи', icon: ProfileIcon },
  history: { label: 'Журнал', icon: HistoryIcon },
  ads: { label: 'Реклама', icon: MoviesIcon },
} as const;

export function AdminPage() {
  const { state, refresh } = useAuth();
  const [params] = useSearchParams();
  const tab = getAdminTab(params.get('tab'));
  if (state.status === 'loading') return <AdminPageSkeleton />;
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

  const accountKey = getAuthAccountKey(state.user);
  return (
    <div key={accountKey} className={workspaceClass}>
      <header className={workspaceHeaderClass}>
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-control bg-watermark/25 text-accent-text sm:size-14">
            <ShieldIcon aria-hidden="true" className="size-6 sm:size-7" />
          </span>
          <h1
            data-page-heading
            tabIndex={-1}
            className="text-2xl font-bold tracking-tight text-text-primary sm:text-4xl"
          >
            Админка
          </h1>
        </div>
        <Link
          to={routePaths.profile}
          className={`inline-flex min-h-11 items-center gap-2 rounded-control border border-context-border bg-surface px-3 font-semibold text-text-primary hover:bg-interactive-hover sm:px-4 ${adminLinkFocusClass}`}
        >
          <LeftIcon aria-hidden="true" className="size-5 text-accent-text" />В профиль
        </Link>
      </header>
      <div className={workspaceGridClass}>
        <nav aria-label="Разделы админки" className={workspaceNavClass}>
          {adminTabs.map((value) => {
            const { label, icon: Icon } = sections[value];
            return (
              <Link
                key={value}
                to={value === 'reports' ? routePaths.admin : `?tab=${value}`}
                aria-current={tab === value ? 'page' : undefined}
                className={`flex min-h-12 min-w-0 items-center gap-2 rounded-control border border-transparent px-2 py-2 font-semibold leading-snug text-text-secondary hover:bg-interactive-hover hover:text-text-primary aria-[current=page]:border-context-border aria-[current=page]:bg-watermark/15 aria-[current=page]:text-accent-text sm:justify-center sm:text-center lg:justify-start lg:px-3 lg:text-left ${adminLinkFocusClass}`}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0 sm:size-5" />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="min-w-0">
          {tab === 'reports' && (
            <AdminModeration key="reports" mode="reports" accountKey={accountKey} />
          )}
          {tab === 'hidden' && (
            <AdminModeration key="hidden" mode="hidden" accountKey={accountKey} />
          )}
          {tab === 'users' && <AdminUsers accountKey={accountKey} />}
          {tab === 'requests' && <AdminProfileChangeRequests accountKey={accountKey} />}
          {tab === 'history' && <AdminHistory accountKey={accountKey} />}
          {tab === 'ads' && <PlaybackAdsSettings accountKey={accountKey} />}
        </div>
      </div>
    </div>
  );
}
