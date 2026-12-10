import { AccountControl } from '@/features/account';
import { ThemeToggle } from '@/features/theme';
import { Logo, DeviceIcon, type IconProps } from '@/shared';
import type { ComponentType, MouseEvent, ReactNode } from 'react';
import { NavLink } from 'react-router';

type DesktopNavigationItem = {
  label: string;
  path: string;
  icon: ComponentType<IconProps>;
  activeIcon: ComponentType<IconProps>;
  labelClassName?: string;
};

type DesktopNavigationProps = {
  homePath: string;
  profilePath: string;
  primaryItems: readonly DesktopNavigationItem[];
  secondaryItems: readonly DesktopNavigationItem[];
  onItemIntent?: (path: string) => void;
  onItemClick?: (event: MouseEvent<HTMLAnchorElement>, path: string) => void;
  supportCard?: ReactNode;
  notifications?: ReactNode;
  onCompanionClick?: () => void;
  companionOpen?: boolean;
};

function getLinkClassName({ isActive }: { isActive: boolean }) {
  return [
    'flex min-h-12 items-center gap-3 rounded-control px-3 text-body font-semibold',
    'transition-[background-color,color,transform] duration-200 ease-out',
    'active:scale-[0.985] active:duration-75',
    'motion-reduce:transform-none motion-reduce:transition-none',
    isActive
      ? 'bg-surface-elevated text-text-primary'
      : 'text-text-secondary hover:bg-interactive-hover hover:text-text-primary',
  ].join(' ');
}

export function DesktopNavigation({
  homePath,
  primaryItems,
  secondaryItems,
  profilePath,
  onItemIntent,
  onItemClick,
  supportCard,
  notifications,
  onCompanionClick,
  companionOpen = false,
}: DesktopNavigationProps) {
  return (
    <aside className="flex h-dvh w-64 shrink-0 flex-col overflow-y-auto px-5 py-6 [scrollbar-width:none]">
      <NavLink
        to={homePath}
        aria-label="Перейти на главную"
        className={[
          'mb-8 w-fit rounded-control p-2',
          'transition-transform duration-200 ease-out active:scale-[0.98] active:duration-75',
          'motion-reduce:transform-none motion-reduce:transition-none',
        ].join(' ')}
      >
        <Logo />
      </NavLink>

      <nav aria-label="Основная навигация">
        <ul className="flex flex-col gap-2">
          {primaryItems.map((item) => {
            return (
              <li key={item.path}>
                <NavLink
                  to={item.path}
                  end={item.path === homePath}
                  className={getLinkClassName}
                  onClick={(event) => onItemClick?.(event, item.path)}
                  onFocus={() => onItemIntent?.(item.path)}
                  onPointerEnter={() => onItemIntent?.(item.path)}
                  onPointerDown={(event) => {
                    if (event.pointerType === 'touch') onItemIntent?.(item.path);
                  }}
                >
                  {({ isActive }) => {
                    const Icon = isActive ? item.activeIcon : item.icon;

                    return (
                      <>
                        <Icon className="size-5 shrink-0" />
                        <span className={item.labelClassName}>{item.label}</span>
                      </>
                    );
                  }}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>

      <nav aria-label="Личная навигация" className="mt-8">
        <ul className="flex flex-col gap-2">
          {secondaryItems.map((item) => {
            return (
              <li key={item.path}>
                <NavLink
                  to={item.path}
                  className={getLinkClassName}
                  onFocus={() => onItemIntent?.(item.path)}
                  onPointerEnter={() => onItemIntent?.(item.path)}
                >
                  {({ isActive }) => {
                    const Icon = isActive ? item.activeIcon : item.icon;

                    return (
                      <>
                        <Icon className="size-5 shrink-0" />
                        {item.label}
                      </>
                    );
                  }}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="min-h-0 flex-1" />

      {supportCard}

      {onCompanionClick && (
        <button
          type="button"
          onClick={onCompanionClick}
          aria-haspopup="dialog"
          aria-expanded={companionOpen}
          className={[getLinkClassName({ isActive: companionOpen }), 'w-full text-left'].join(' ')}
        >
          <DeviceIcon className="size-5 shrink-0" />
          yaneCompanion
        </button>
      )}

      <div className="flex items-center justify-between px-2 pt-5">
        <ThemeToggle />

        <div className="relative">
          <AccountControl profilePath={profilePath} placement="top" />
          {notifications}
        </div>
      </div>
    </aside>
  );
}
