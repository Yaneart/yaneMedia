import type { MouseEvent } from 'react';
import { useNavigate } from 'react-router';

export function useKidsTransition(path: string) {
  const navigate = useNavigate();

  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      typeof document.startViewTransition !== 'function' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;

    event.preventDefault();
    const root = document.documentElement;
    if (root.hasAttribute('data-kids-transition')) return;

    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.detail ? event.clientX : bounds.left + bounds.width / 2;
    const y = event.detail ? event.clientY : bounds.top + bounds.height / 2;
    const radius = Math.hypot(
      Math.max(x, root.clientWidth - x),
      Math.max(y, root.clientHeight - y),
    );
    const geometry = {
      '--kids-origin': `${x}px ${y}px`,
      '--kids-cover-radius': `${Math.ceil(radius) + 2}px`,
    };
    for (const [name, value] of Object.entries(geometry)) root.style.setProperty(name, value);
    root.setAttribute('data-kids-transition', '');

    const cleanUp = () => {
      root.removeAttribute('data-kids-transition');
      for (const name of Object.keys(geometry)) root.style.removeProperty(name);
    };
    const transition = document.startViewTransition(() => navigate(path, { flushSync: true }));
    void transition.ready.catch(() => {});
    void transition.finished.then(cleanUp, cleanUp);
  };
}
