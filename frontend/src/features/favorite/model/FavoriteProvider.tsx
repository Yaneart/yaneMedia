import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  useGuestMigration,
  getAuthAccountKey,
  clearAccountQueries,
  useAuth,
} from '@/entities/auth';
import type { CanonicalMediaRef, MediaLocator, MediaRef } from '@/entities/media';
import { ApiClientError } from '@/shared/api';
import {
  addAccountFavorites,
  deleteAccountFavorite,
  getAccountFavorites,
  type AccountFavorites,
} from '../api/favoritesApi';
import {
  accountFavoritesQueryKey,
  applyFavoriteChange,
  captureFavoritePositions,
  FAVORITES_BATCH_LIMIT,
  restoreFavoritePositions,
  type FavoriteChange,
  type FavoritePosition,
} from './accountFavorites';
import { FavoriteContext } from './favoriteContext';
import {
  canonicalizeFavoriteMediaRefs,
  loadFavoriteMediaRefs,
  saveFavoriteMediaRefs,
} from './favoriteStorage';

type FavoriteProviderProps = {
  children: ReactNode;
};

type AccountFavoriteMutation = {
  userId: string;
  change: FavoriteChange;
  origin: 'manual' | 'migration';
};

type AccountFavoriteRollback = {
  positions: FavoritePosition[];
  queryKey: ReturnType<typeof accountFavoritesQueryKey>;
};

async function executeAccountMutation(
  { change }: AccountFavoriteMutation,
  checkOwner: () => void,
): Promise<AccountFavorites> {
  checkOwner();
  if (change.type === 'remove') {
    return deleteAccountFavorite(change.mediaRefs[0]);
  }

  let result: AccountFavorites = { mediaRefs: [] };

  for (let offset = 0; offset < change.mediaRefs.length; offset += FAVORITES_BATCH_LIMIT) {
    checkOwner();
    result = await addAccountFavorites(
      change.mediaRefs.slice(offset, offset + FAVORITES_BATCH_LIMIT),
    );
  }

  return result;
}

export function FavoriteProvider({ children }: FavoriteProviderProps) {
  const { state: authState, setGuest, refresh: refreshAuth } = useAuth();
  const queryClient = useQueryClient();
  const accountUserId =
    authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : null;
  const [guestMediaRefs, setGuestMediaRefs] = useGuestMigration(
    accountUserId,
    loadFavoriteMediaRefs,
    saveFavoriteMediaRefs,
    new Set<MediaRef>(),
    (guest, pending) => ({ guest: new Set(), pending: new Set([...guest, ...pending]) }),
  );
  const currentUserIdRef = useRef(accountUserId);
  const renderedUserIdRef = useRef(accountUserId);
  const activeAccountMutationsRef = useRef(0);
  const migrationAttemptRef = useRef<string | null>(null);
  const [updatingMediaRefs, setUpdatingMediaRefs] = useState<ReadonlySet<MediaRef>>(new Set());

  currentUserIdRef.current = accountUserId;

  useEffect(() => {
    const previousUserId = renderedUserIdRef.current;
    if (previousUserId && previousUserId !== accountUserId) {
      clearAccountQueries(queryClient, previousUserId);
    }
    if (previousUserId !== accountUserId) {
      migrationAttemptRef.current = null;
      setUpdatingMediaRefs(new Set());
    }
    renderedUserIdRef.current = accountUserId;
  }, [accountUserId, queryClient]);

  const accountQuery = useQuery({
    queryKey: accountFavoritesQueryKey(accountUserId ?? 'inactive'),
    queryFn: ({ signal }) => getAccountFavorites(signal),
    enabled: accountUserId !== null,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: () => activeAccountMutationsRef.current === 0,
    refetchOnReconnect: () => activeAccountMutationsRef.current === 0,
  });

  const mutation = useMutation<
    AccountFavorites,
    Error,
    AccountFavoriteMutation,
    AccountFavoriteRollback | undefined
  >({
    mutationFn: (variables) =>
      executeAccountMutation(variables, () => {
        if (currentUserIdRef.current !== variables.userId)
          throw new DOMException('Account changed', 'AbortError');
      }),
    onMutate: async (variables) => {
      activeAccountMutationsRef.current += 1;
      setUpdatingMediaRefs((current) => {
        const next = new Set(current);
        variables.change.mediaRefs.forEach((mediaRef) => next.add(mediaRef));
        return next;
      });

      const queryKey = accountFavoritesQueryKey(variables.userId);
      await queryClient.cancelQueries({ queryKey, exact: true });

      if (currentUserIdRef.current !== variables.userId) return undefined;

      const current = queryClient.getQueryData<AccountFavorites>(queryKey) ?? { mediaRefs: [] };
      const positions = captureFavoritePositions(current, variables.change.mediaRefs);
      queryClient.setQueryData(queryKey, applyFavoriteChange(current, variables.change));

      return { positions, queryKey };
    },
    onSuccess: (result, variables) => {
      if (currentUserIdRef.current !== variables.userId) return;

      queryClient.setQueryData<AccountFavorites>(
        accountFavoritesQueryKey(variables.userId),
        (current) =>
          variables.origin === 'migration'
            ? result
            : applyFavoriteChange(current ?? result, variables.change),
      );

      if (variables.origin === 'migration' || variables.change.type === 'remove') {
        const confirmedRefs = new Set(variables.change.mediaRefs);
        setGuestMediaRefs((current) => {
          if (![...confirmedRefs].some((mediaRef) => current.has(mediaRef))) return current;

          const next = new Set(current);
          confirmedRefs.forEach((mediaRef) => next.delete(mediaRef));
          return next;
        });
      }
    },
    onError: (error, variables, rollback) => {
      if (currentUserIdRef.current !== variables.userId) return;

      if (error instanceof ApiClientError && error.status === 401) {
        setGuest();
        return;
      }

      if (rollback) {
        queryClient.setQueryData<AccountFavorites>(rollback.queryKey, (current) =>
          restoreFavoritePositions(current ?? { mediaRefs: [] }, rollback.positions),
        );
      }

      if (variables.origin === 'migration') {
        void queryClient.invalidateQueries({
          queryKey: accountFavoritesQueryKey(variables.userId),
          exact: true,
        });
      }
    },
    onSettled: (_result, _error, variables) => {
      activeAccountMutationsRef.current = Math.max(0, activeAccountMutationsRef.current - 1);
      if (currentUserIdRef.current !== variables.userId) return;
      setUpdatingMediaRefs((current) => {
        const next = new Set(current);
        variables.change.mediaRefs.forEach((mediaRef) => next.delete(mediaRef));
        return next;
      });

      if (activeAccountMutationsRef.current === 0) {
        void queryClient.invalidateQueries({
          queryKey: accountFavoritesQueryKey(variables.userId),
          exact: true,
        });
      }
    },
  });
  const { isError: isMutationError, mutate, reset, variables } = mutation;

  const runAccountMutation = useCallback(
    (change: FavoriteChange, origin: AccountFavoriteMutation['origin']): boolean => {
      if (!accountUserId) return false;

      reset();
      mutate({ userId: accountUserId, change, origin });
      return true;
    },
    [accountUserId, mutate, reset],
  );

  const guestFingerprint = useMemo(() => [...guestMediaRefs].join('\u0000'), [guestMediaRefs]);

  useEffect(() => {
    if (!accountUserId || !accountQuery.data || guestMediaRefs.size === 0) return;

    const attemptKey = `${accountUserId}:${guestFingerprint}`;
    if (migrationAttemptRef.current === attemptKey) return;

    if (runAccountMutation({ type: 'add', mediaRefs: Array.from(guestMediaRefs) }, 'migration')) {
      migrationAttemptRef.current = attemptKey;
    }
  }, [accountQuery.data, accountUserId, guestFingerprint, guestMediaRefs, runAccountMutation]);

  useEffect(() => {
    if (
      accountUserId &&
      accountQuery.error instanceof ApiClientError &&
      accountQuery.error.status === 401
    ) {
      setGuest();
    }
  }, [accountQuery.error, accountUserId, setGuest]);

  const accountMediaRefs = useMemo(() => {
    if (!accountQuery.data) return new Set<MediaRef>();
    return new Set([...accountQuery.data.mediaRefs, ...guestMediaRefs]);
  }, [accountQuery.data, guestMediaRefs]);

  const favoriteMediaRefs = authState.status === 'guest' ? guestMediaRefs : accountMediaRefs;
  const storageMode =
    authState.status === 'guest'
      ? 'guest'
      : authState.status === 'authenticated'
        ? 'account'
        : 'unavailable';
  const status =
    authState.status === 'loading'
      ? 'loading'
      : authState.status === 'error'
        ? 'error'
        : authState.status === 'guest' || accountQuery.data
          ? 'ready'
          : accountQuery.isPending
            ? 'loading'
            : 'error';
  const canUpdateFavorites =
    status === 'ready' && (storageMode === 'guest' || accountQuery.data !== undefined);

  const updateGuestFavorites = useCallback(
    (mediaRef: MediaRef, shouldAdd: boolean) => {
      setGuestMediaRefs((current) => {
        if (current.has(mediaRef) === shouldAdd) return current;

        const next = new Set(current);
        if (shouldAdd) next.add(mediaRef);
        else next.delete(mediaRef);
        return next;
      });
    },
    [setGuestMediaRefs],
  );

  const updateFavorite = useCallback(
    (mediaRef: MediaRef, shouldAdd: boolean) => {
      if (!canUpdateFavorites) return;

      if (storageMode === 'guest') {
        updateGuestFavorites(mediaRef, shouldAdd);
        return;
      }

      if (storageMode === 'account') {
        runAccountMutation(
          shouldAdd
            ? { type: 'add', mediaRefs: [mediaRef] }
            : { type: 'remove', mediaRefs: [mediaRef] },
          'manual',
        );
      }
    },
    [canUpdateFavorites, runAccountMutation, storageMode, updateGuestFavorites],
  );

  const failedChange =
    isMutationError && variables?.userId === accountUserId ? variables : undefined;

  const retry = useCallback(() => {
    if (authState.status === 'error') {
      void refreshAuth();
      return;
    }

    if (failedChange) {
      runAccountMutation(failedChange.change, failedChange.origin);
      return;
    }

    if (accountUserId) void accountQuery.refetch();
  }, [
    accountQuery,
    accountUserId,
    authState.status,
    failedChange,
    refreshAuth,
    runAccountMutation,
  ]);

  const isFavorite = useCallback(
    (mediaRef: MediaRef) => favoriteMediaRefs.has(mediaRef),
    [favoriteMediaRefs],
  );
  const isFavoriteUpdating = useCallback(
    (mediaRef: MediaRef) => updatingMediaRefs.has(mediaRef),
    [updatingMediaRefs],
  );
  const addFavorite = useCallback(
    (mediaRef: MediaRef) => updateFavorite(mediaRef, true),
    [updateFavorite],
  );
  const removeFavorite = useCallback(
    (mediaRef: MediaRef) => updateFavorite(mediaRef, false),
    [updateFavorite],
  );
  const toggleFavorite = useCallback(
    (mediaRef: MediaRef) => updateFavorite(mediaRef, !favoriteMediaRefs.has(mediaRef)),
    [favoriteMediaRefs, updateFavorite],
  );
  const canonicalizeFavorites = useCallback(
    (canonicalMediaRefs: ReadonlyMap<MediaLocator, CanonicalMediaRef>) => {
      setGuestMediaRefs((current) => {
        const next = canonicalizeFavoriteMediaRefs(current, canonicalMediaRefs);
        return next.size === current.size && [...next].every((mediaRef) => current.has(mediaRef))
          ? current
          : next;
      });
    },
    [setGuestMediaRefs],
  );

  return (
    <FavoriteContext
      value={{
        favoriteMediaRefs,
        status,
        storageMode,
        canUpdateFavorites,
        saveErrorMessage: failedChange
          ? failedChange.origin === 'migration'
            ? 'Не удалось перенести избранное в аккаунт.'
            : failedChange.change.type === 'remove'
              ? 'Не удалось убрать из избранного.'
              : 'Не удалось добавить в избранное.'
          : undefined,
        dismissSaveError: reset,
        isFavorite,
        isFavoriteUpdating,
        addFavorite,
        removeFavorite,
        toggleFavorite,
        canonicalizeFavorites,
        retry,
      }}
    >
      {children}
    </FavoriteContext>
  );
}
