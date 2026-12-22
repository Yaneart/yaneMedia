import { useSyncExternalStore } from 'react';
import { matchPath } from 'react-router';
import { routePaths } from '@/shared/routing/routes';

const key = 'yanemedia:kids-lock';

export function getKidsLock(): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function setKidsLock(email: string | null) {
  if (email === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, email);
  window.dispatchEvent(new Event(key));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) onChange();
  };
  window.addEventListener(key, onChange);
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onChange);
  return () => {
    window.removeEventListener(key, onChange);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onChange);
  };
}

export function useKidsLock() {
  return useSyncExternalStore(subscribe, getKidsLock);
}

export function isKidsPath(pathname: string) {
  return Boolean(matchPath(routePaths.kids, pathname) || matchPath(routePaths.kidsMedia, pathname));
}
