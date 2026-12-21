import { useAuth } from '@/entities/auth';
import { AccountControl } from '@/features/account';
import { ThemeToggle } from '@/features/theme';
import {
  FavoriteFilledIcon,
  FavoriteIcon,
  HistoryFilledIcon,
  HistoryIcon,
  Logo,
  MoreIcon,
  Popover,
  SearchFilledIcon,
  SearchIcon,
  DeviceIcon,
  IconButton,
  Button,
} from '@/shared';
import { NavLink, useLocation } from 'react-router';
import HandHeartIcon from '@mingcute/react/core-regular/hand-heart';
import type { ReactNode } from 'react';

type MobileHeaderProps = {
  homePath: string;
  searchPath: string;
  favoritesPath: string;
  historyPath: string;
  profilePath: string;
  notifications?: ReactNode;
  onSupportClick?: () => void;
  onCompanionClick?: () => void;
};

function getHeaderControlClassName(isActive: boolean) {
  return [
    'flex size-12 shrink-0 items-center justify-center rounded-control border bg-background',
    'transition-[background-color,border-color,color,transform] duration-200 ease-out',
    'hover:bg-interactive-hover active:scale-[0.97] active:duration-75',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20',
    'motion-reduce:transform-none motion-reduce:transition-none',
    isActive
      ? 'border-watermark/70 bg-navigation-active text-navigation-active-text'
      : 'border-navigation-border text-text-primary',
  ].join(' ');
}

export function MobileHeader({
  homePath,
  searchPath,
  favoritesPath,
  historyPath,
  profilePath,
  notifications,
  onSupportClick,
  onCompanionClick,
}: MobileHeaderProps) {
  const { state } = useAuth();
  const { pathname } = useLocation();
  const isLibraryRoute = pathname === favoritesPath || pathname === historyPath;

  return (
    <header className="bg-[var(--theme-home-background)] pt-[env(safe-area-inset-top)]">
      <div className="flex min-h-16 items-center justify-between gap-2 px-page">
        <NavLink
          to={homePath}
          aria-label="Перейти на главную"
          className={[
            'flex shrink-0 items-center rounded-control',
            'transition-transform duration-200 ease-out active:scale-[0.98] active:duration-75',
            'motion-reduce:transform-none motion-reduce:transition-none',
          ].join(' ')}
        >
          <Logo compact />
        </NavLink>

        <div className="flex items-center gap-1.5 min-[360px]:gap-2">
          <NavLink
            to={searchPath}
            aria-label="Поиск"
            data-hint="Поиск"
            className={({ isActive }) => getHeaderControlClassName(isActive)}
          >
            {({ isActive }) => {
              const Icon = isActive ? SearchFilledIcon : SearchIcon;

              return <Icon aria-hidden="true" className="size-5" />;
            }}
          </NavLink>

          <Popover
            trigger={<MoreIcon className="size-5" />}
            triggerLabel="Открыть разделы пользователя"
            align="center"
            triggerSize="custom"
            triggerVariant="bare"
            panelClassName="w-52 max-w-[calc(100vw-2rem)] rounded-control bg-background p-2 lg:hidden"
            triggerClassName={getHeaderControlClassName(isLibraryRoute)}
            restoreFocusOnClose
          >
            {(closePopover) => (
              <>
                <nav
                  aria-label="Разделы пользователя"
                  className="grid auto-cols-fr grid-flow-col gap-1.5"
                >
                  {onCompanionClick && (
                    <IconButton
                      variant="bare"
                      size="custom"
                      className="h-11 w-full rounded-lg border border-border bg-background text-text-primary hover:bg-interactive-hover focus-visible:ring-watermark/60"
                      aria-label="Локальный помощник"
                      data-hint="Локальный помощник"
                      aria-haspopup="dialog"
                      onClick={() => {
                        closePopover();
                        onCompanionClick();
                      }}
                    >
                      <DeviceIcon className="size-5" />
                    </IconButton>
                  )}
                  <NavLink
                    to={favoritesPath}
                    aria-label="Открыть избранное"
                    data-hint="Избранное"
                    className={({ isActive }) =>
                      [
                        'flex h-11 items-center justify-center rounded-lg border',
                        'transition-[background-color,border-color,color] duration-200 ease-out',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-watermark/60',
                        isActive
                          ? 'border-watermark/70 bg-navigation-active text-navigation-active-text'
                          : 'border-border bg-background text-text-primary hover:bg-interactive-hover',
                      ].join(' ')
                    }
                    onClick={closePopover}
                  >
                    {({ isActive }) => {
                      const FavoriteStateIcon = isActive ? FavoriteFilledIcon : FavoriteIcon;

                      return <FavoriteStateIcon className="size-5 shrink-0" />;
                    }}
                  </NavLink>

                  <NavLink
                    to={historyPath}
                    aria-label="Открыть историю"
                    data-hint="История"
                    className={({ isActive }) =>
                      [
                        'flex h-11 items-center justify-center rounded-lg border',
                        'transition-[background-color,border-color,color] duration-200 ease-out',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-watermark/60',
                        isActive
                          ? 'border-watermark/70 bg-navigation-active text-navigation-active-text'
                          : 'border-border bg-background text-text-primary hover:bg-interactive-hover',
                      ].join(' ')
                    }
                    onClick={closePopover}
                  >
                    {({ isActive }) => {
                      const HistoryStateIcon = isActive ? HistoryFilledIcon : HistoryIcon;

                      return <HistoryStateIcon className="size-5 shrink-0" />;
                    }}
                  </NavLink>
                </nav>
                {onSupportClick && (
                  <Button
                    variant="secondary"
                    className="mt-1.5 w-full whitespace-nowrap"
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      closePopover();
                      onSupportClick();
                    }}
                  >
                    <HandHeartIcon aria-hidden="true" className="size-5 shrink-0" />
                    Поддержать проект
                  </Button>
                )}
                {state.status === 'guest' && (
                  <div className="mt-2 grid justify-center border-t border-border pt-2">
                    <ThemeToggle />
                  </div>
                )}
              </>
            )}
          </Popover>

          {notifications}
          <AccountControl profilePath={profilePath} />
        </div>
      </div>
    </header>
  );
}
