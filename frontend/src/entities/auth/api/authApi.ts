import { apiRequest } from '@/shared/api';

import type {
  AuthSuccessResponse,
  AuthSessionResponse,
  AuthUserResponse,
  LoginPayload,
  RegisterPayload,
  RegisterResponse,
  RequestPasswordResetPayload,
  ResendVerificationPayload,
  ResetPasswordPayload,
  VerifyEmailPayload,
} from '../model/auth';

function postAuth<T>(path: string, payload?: unknown): Promise<T> {
  return apiRequest<T>(`/auth/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-YaneMedia-CSRF': '1',
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

export function register(payload: RegisterPayload): Promise<RegisterResponse> {
  return postAuth<RegisterResponse>('register', payload);
}

export function getTelegramStatus(signal?: AbortSignal): Promise<{ enabled: boolean }> {
  return apiRequest('/auth/telegram', { signal });
}

export function startTelegram(
  mode: 'login' | 'link',
  returnTo?: string,
  intent?: string,
): Promise<{ url: string }> {
  return postAuth('telegram/start', { mode, returnTo, intent });
}

export function addEmail(payload: LoginPayload): Promise<AuthSuccessResponse> {
  return postAuth('email/add', payload);
}

export function confirmAddedEmail(payload: VerifyEmailPayload): Promise<AuthSuccessResponse> {
  return postAuth('email/confirm', payload);
}

export function login(payload: LoginPayload): Promise<AuthUserResponse> {
  return postAuth<AuthUserResponse>('login', payload);
}

export function me(signal?: AbortSignal): Promise<AuthSessionResponse> {
  return apiRequest<AuthSessionResponse>('/auth/me', {
    credentials: 'include',
    signal,
  });
}

export function logout(): Promise<AuthSuccessResponse> {
  return postAuth<AuthSuccessResponse>('logout');
}

export function verifyEmail(payload: VerifyEmailPayload): Promise<AuthSuccessResponse> {
  return postAuth<AuthSuccessResponse>('verify-email', payload);
}

export function resendVerification(
  payload: ResendVerificationPayload,
): Promise<AuthSuccessResponse> {
  return postAuth<AuthSuccessResponse>('resend-verification', payload);
}

export function requestPasswordReset(
  payload: RequestPasswordResetPayload,
): Promise<AuthSuccessResponse> {
  return postAuth<AuthSuccessResponse>('request-password-reset', payload);
}

export function resetPassword(payload: ResetPasswordPayload): Promise<AuthSuccessResponse> {
  return postAuth<AuthSuccessResponse>('reset-password', payload);
}
