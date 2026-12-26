import { useCallback, useLayoutEffect, useState } from 'react';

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
export function useVoiceShortcut(enabled: boolean, toggle: () => void, canTalk = false) {
  const [key, setKey] = useState(() => {
    const saved = preference('shortcut', 'Shift+KeyV');
    return /^Key[A-Z]$/.test(saved) ? 'Shift+' + saved : saved.replace(/^code:/, '');
  });
  const [talkKey, setTalkKey] = useState(() =>
    preference('talkShortcut', key === 'KeyV' ? 'KeyT' : 'KeyV'),
  );
  const [recording, record] = useState<'mute' | 'talk' | null>(null);
  const [held, setHeld] = useState(false);
  const [conflict, setConflict] = useState(false);
  const assign = useCallback(
    (action: 'mute' | 'talk', value: string) => {
      if (value && value === (action === 'mute' ? talkKey : key)) {
        setConflict(true);
        return;
      }
      if (action === 'mute') {
        setKey(value);
        remember('talkShortcut', talkKey);
        remember('shortcut', value ? 'code:' + value : '');
      } else {
        setTalkKey(value);
        remember('talkShortcut', value);
      }
      record(null);
    },
    [key, talkKey],
  );
  useLayoutEffect(() => {
    if (!recording && !enabled) return;
    function release() {
      setHeld(false);
    }
    function keyUp(e: KeyboardEvent) {
      const modifier = e.code.replace(/(Left|Right)$/, '').replace(/^Control$/, 'Ctrl');
      if (talkKey.split('+').some((part) => part === e.code || part === modifier)) release();
    }
    function handle(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.code === 'Tab') return;
      const value = binding(e);
      if (recording) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code === 'Escape') record(null);
        else if (value && !e.repeat) assign(recording, value);
        return;
      }
      const talk = canTalk && value === talkKey;
      if (
        !value ||
        (!talk && value !== key) ||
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
      if (!e.repeat) {
        if (talk) setHeld(true);
        else toggle();
      }
    }
    window.addEventListener('keydown', handle, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    return () => {
      window.removeEventListener('keydown', handle, true);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
      release();
    };
  }, [enabled, key, talkKey, recording, toggle, canTalk, assign]);
  function shortcut(action: 'mute' | 'talk', value: string) {
    return {
      label: keyName(value),
      recording: recording === action,
      conflict: recording === action && conflict,
      record(start: boolean) {
        setConflict(false);
        record(start ? action : null);
      },
      clear: () => assign(action, ''),
    };
  }
  return { ...shortcut('mute', key), talk: shortcut('talk', talkKey), held };
}
