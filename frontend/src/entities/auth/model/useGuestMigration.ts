import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from 'react';

export function migrationStorageKey(key: string, owner?: string) {
  return owner ? `${key}:pending:${encodeURIComponent(owner)}` : key;
}

export function useGuestMigration<T extends object>(
  owner: string | null,
  load: (owner?: string) => T,
  save: (value: T, owner?: string) => boolean,
  empty: T,
  claim: (guest: T, pending: T) => { guest: T; pending: T },
) {
  const [state, setState] = useState(() => ({
    owner: null as string | null,
    value: load(),
    changed: false,
  }));
  const unsavedGuest = useRef<T | null>(null);

  useLayoutEffect(() => {
    if (state.owner === owner) return;

    // Another tab may already have claimed the guest list. Read both lists
    // at login and persist ownership before exposing entries for upload.
    const guest = unsavedGuest.current ?? load();
    let value = guest;
    if (owner) {
      const pending = load(owner);
      const next = claim(guest, pending);
      value = pending;
      if (save(next.pending, owner)) {
        unsavedGuest.current = save(next.guest) ? null : next.guest;
        value = next.pending;
      }
    }
    setState({ owner, value, changed: false });
  }, [owner, state.owner, load, save, claim]);

  useLayoutEffect(() => {
    if (!state.changed || state.owner !== owner) return;
    if (owner) save(state.value, owner);
    else unsavedGuest.current = save(state.value) ? null : state.value;
  }, [state, owner, save]);

  const update = useCallback(
    (change: SetStateAction<T>) => {
      setState((current) => {
        if (current.owner !== owner) return current;
        const value = typeof change === 'function' ? change(current.value) : change;
        return value === current.value ? current : { owner, value, changed: true };
      });
    },
    [owner],
  );
  return [state.owner === owner ? state.value : empty, update] as const;
}
