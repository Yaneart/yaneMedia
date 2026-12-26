import { useEffect, useState } from 'react';

export function remember(key: string, value: string) {
  try {
    localStorage.setItem('yaneMedia.voice.' + key, value);
  } catch {
    /* Private browsing */
  }
}
export function preference(key: string, fallback = '') {
  try {
    return localStorage.getItem('yaneMedia.voice.' + key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function binding(e: KeyboardEvent) {
  if (!e.code || /^(Shift|Alt|Control|Meta)(Left|Right)$|^(Escape|Tab|Unidentified)$/.test(e.code))
    return '';
  return [
    e.ctrlKey && 'Ctrl',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    e.metaKey && 'Meta',
    e.code,
  ]
    .filter(Boolean)
    .join('+');
}
export function keyName(value: string) {
  return value
    .replace(/Key([A-Z])$|Digit(\d)$/, '$1$2')
    .replace('Numpad', 'Num ')
    .replaceAll('+', ' + ');
}
export function useVoiceShortcut(enabled: boolean, toggle: () => void) {
  const [key, setKey] = useState(() => {
    const saved = preference('shortcut', 'Shift+KeyV');
    return /^Key[A-Z]$/.test(saved) ? 'Shift+' + saved : saved.replace(/^code:/, '');
  });
  const [recording, record] = useState(false);
  function assign(value: string) {
    setKey(value);
    remember('shortcut', value ? 'code:' + value : '');
    record(false);
  }
  useEffect(() => {
    if (!recording && (!enabled || !key)) return;
    function handle(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.code === 'Tab') return;
      const value = binding(e);
      if (recording) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code === 'Escape') record(false);
        else if (value && !e.repeat) assign(value);
        return;
      }
      if (
        value !== key ||
        e
          .composedPath()
          .some(
            (el) =>
              el instanceof HTMLElement &&
              (el.isContentEditable ||
                el.matches('input,textarea,select,[role=textbox],[role=listbox]') ||
                (['Space', 'Enter', 'NumpadEnter'].includes(e.code) && el.matches('a,button'))),
          )
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // The player never receives this keydown. Reuse its shortcut state so
      // it can restore the ring on Tab, pointerdown or a focus change.
      for (const node of e.composedPath()) {
        if (node instanceof HTMLElement && node.matches('.yp-player')) {
          node.setAttribute('data-shortcut-focus', '');
          break;
        }
      }
      if (!e.repeat) toggle();
    }
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  }, [enabled, key, recording, toggle]);
  return { label: keyName(key), recording, record, clear: () => assign('') };
}
