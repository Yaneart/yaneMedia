import type { User } from './entities/user.entity';

export const PROFILE_IDENTITY_FIELDS = ['displayName', 'handle'] as const;
export type ProfileIdentityField = (typeof PROFILE_IDENTITY_FIELDS)[number];
export type ProfileIdentityRemaining = Record<ProfileIdentityField, number | null>;

export function remainingIdentityChanges(
  user: Pick<
    User,
    | 'role'
    | 'profileChangesUnlimited'
    | 'displayNameChanges'
    | 'handleChanges'
    | 'displayNameChangeLimit'
    | 'handleChangeLimit'
  >,
): ProfileIdentityRemaining {
  if (user.role === 'admin' || user.profileChangesUnlimited) {
    return { displayName: null, handle: null };
  }
  return {
    displayName: Math.max(0, user.displayNameChangeLimit - user.displayNameChanges),
    handle: Math.max(0, user.handleChangeLimit - user.handleChanges),
  };
}
