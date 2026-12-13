export interface AuthUser {
  displayName: string;
  email: string | null;
  accountKey?: string;
  createdAt: string;
  canManagePlaybackAds?: true;
}

export interface RegisterPayload {
  displayName: string;
  email: string;
  password: string;
}

export interface RegisterResponse {
  user: AuthUser & { email: string };
}

export function getAuthAccountKey(user: AuthUser): string {
  return user.accountKey ?? user.email ?? '';
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface VerifyEmailPayload {
  token: string;
}

export interface ResendVerificationPayload {
  email: string;
}

export interface RequestPasswordResetPayload {
  email: string;
}

export interface ResetPasswordPayload {
  token: string;
  password: string;
}

export interface AuthUserResponse {
  user: AuthUser;
}

export interface AuthSessionResponse {
  user: AuthUser | null;
}

export interface AuthSuccessResponse {
  success: true;
}
