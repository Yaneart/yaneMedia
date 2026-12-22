import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigationType } from 'react-router';

import { getDocumentTitle } from './routeTitles';
import { routePaths } from '@/shared/routing/routes';
import { mainContentId } from '@/shared';
import {
  campaignFrom,
  externalReferrer,
  metrikaConfigured,
  syncMetrikaPage,
} from '@/shared/lib/yandexMetrika';
import { getAnalyticsPath } from './routeAnalytics';
import { isKidsPath, useKidsLock } from '@/features/kids-lock/kidsLock';

const searchFocusPaths = new Set<string>([
  routePaths.search,
  routePaths.movies,
  routePaths.series,
  routePaths.anime,
]);

export function RouteAccessibility() {
  const locked = useKidsLock();
  const { pathname } = useLocation();
  if (locked && !isKidsPath(pathname)) return <Navigate to={routePaths.kids} replace />;
  return <AccessibleOutlet />;
}

function AccessibleOutlet() {
  const { pathname, search } = useLocation();
  const navigationType = useNavigationType();
  const previousPathnameRef = useRef(pathname);
  const documentPathnameRef = useRef(pathname);
  const keyboardNavigationRef = useRef(false);
  const skipLinkRef = useRef<HTMLAnchorElement>(null);
  const [mediaTitle, setMediaTitle] = useState<{ pathname: string; value: string } | null>(null);

  useLayoutEffect(() => {
    if (!metrikaConfigured) return;
    const path = getAnalyticsPath(pathname);
    syncMetrikaPage(
      path,
      path ? campaignFrom(search) : '',
      externalReferrer(document.referrer, window.location.origin),
    );
  }, [pathname, search]);

  useEffect(() => {
    const markKeyboardNavigation = (event: KeyboardEvent) => {
      const isDocumentUnfocused =
        document.activeElement === document.body ||
        document.activeElement === document.documentElement;

      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        isDocumentUnfocused &&
        skipLinkRef.current
      ) {
        event.preventDefault();
        skipLinkRef.current.focus();
      }

      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Tab') {
        keyboardNavigationRef.current = true;
      }
    };
    const markPointerNavigation = () => {
      keyboardNavigationRef.current = false;
    };

    document.addEventListener('keydown', markKeyboardNavigation, true);
    document.addEventListener('pointerdown', markPointerNavigation, true);

    return () => {
      document.removeEventListener('keydown', markKeyboardNavigation, true);
      document.removeEventListener('pointerdown', markPointerNavigation, true);
    };
  }, []);

  useEffect(() => {
    if (!pathname.startsWith('/media/') && !pathname.startsWith('/kids/media/')) return;

    const readMediaTitle = () => {
      const heading = document.querySelector<HTMLElement>(`#${mainContentId} [data-page-heading]`);
      const value = heading?.textContent?.trim();

      if (!value) return false;

      setMediaTitle({ pathname, value });
      return true;
    };

    if (readMediaTitle()) return;

    const observer = new MutationObserver(() => {
      if (readMediaTitle()) observer.disconnect();
    });

    observer.observe(document.body, { childList: true, subtree: true });
    const timeoutId = window.setTimeout(() => observer.disconnect(), 10_000);

    return () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
    };
  }, [pathname]);

  useEffect(() => {
    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = pathname;
    const focusSearch =
      searchFocusPaths.has(pathname.replace(/\/+$/, '').toLowerCase()) &&
      !window.matchMedia('(width < 64rem), (pointer: coarse)').matches;

    if (
      previousPathname === pathname ||
      navigationType === 'POP' ||
      (!focusSearch && !keyboardNavigationRef.current)
    ) {
      return;
    }

    keyboardNavigationRef.current = false;

    const initialActiveElement = document.activeElement;
    const focusPage = () => {
      const main = document.getElementById(mainContentId);
      const activeElement = document.activeElement;
      const userMovedFocus =
        activeElement !== initialActiveElement &&
        activeElement !== document.body &&
        activeElement !== main;

      if (userMovedFocus) return 'cancelled';

      const target = main?.querySelector<HTMLElement>(
        focusSearch ? '[data-page-search]' : '[data-page-heading]',
      );

      if (target) {
        target.focus({ preventScroll: true });
        return 'complete';
      }

      if (!focusSearch) main?.focus({ preventScroll: true });
      return 'waiting';
    };

    if (focusPage() !== 'waiting') return;

    let timeoutId: number | undefined;
    const observer = new MutationObserver(() => {
      if (focusPage() !== 'waiting') stopWaiting();
    });
    const stopWaiting = () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', stopWaiting, true);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };

    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('pointerdown', stopWaiting, { capture: true, once: true });

    timeoutId = window.setTimeout(stopWaiting, 10_000);

    return stopWaiting;
  }, [navigationType, pathname]);

  const documentTitle =
    mediaTitle?.pathname === pathname
      ? `${mediaTitle.value} — yaneMedia`
      : getDocumentTitle(pathname);

  useEffect(() => {
    if (documentPathnameRef.current !== pathname) {
      documentPathnameRef.current = pathname;
      document.head.querySelectorAll('[data-route-seo]').forEach((tag) => tag.remove());
    }

    if (!document.head.querySelector('[data-route-seo]')) {
      document.title = documentTitle;
    }
  }, [documentTitle, pathname]);

  return (
    <>
      <a
        ref={skipLinkRef}
        href={`#${mainContentId}`}
        className={[
          'fixed top-3 left-1/2 z-50 -translate-x-1/2 -translate-y-[calc(100%+1rem)]',
          'max-w-[calc(100%-1.5rem)] rounded-control border border-border',
          'bg-surface-elevated px-4 py-2.5 text-sm font-semibold whitespace-nowrap text-text-primary',
          'shadow-overlay',
          'transition-transform duration-200 ease-out focus:translate-y-0',
          'motion-reduce:transition-none',
        ].join(' ')}
      >
        Перейти к основному содержимому
      </a>
      <Outlet />
    </>
  );
}
