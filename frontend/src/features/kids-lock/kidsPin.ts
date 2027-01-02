import { ApiClientError, apiRequest } from '@/shared/api';

const endpoint = '/profile/kids-pin';
const profileStatus = { credentials: 'include', cache: 'no-store' } as const;
type KidsPinStatus = { configured: boolean; email: string | null };

export const kidsPinSettingsPath = '/profile#kids-pin';

export function getKidsPinStatus(signal?: AbortSignal) {
  return apiRequest<KidsPinStatus>(endpoint, { ...profileStatus, signal });
}

function pinRequest<T>(path: string, method: string, body: object) {
  return apiRequest<T>(path, {
    ...profileStatus,
    method,
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify(body),
  });
}

export function setKidsPin(pin: string, password: string) {
  return pinRequest<KidsPinStatus>(endpoint, 'PUT', { pin, password });
}

export function removeKidsPin(password: string) {
  return pinRequest<KidsPinStatus>(endpoint, 'DELETE', { password });
}

export async function verifyKidsPin(pin: string, email: string) {
  const result = await pinRequest<{ verified: boolean }>(`${endpoint}/verify`, 'POST', {
    pin,
    email,
  });
  if (result.verified !== true) throw new Error('Invalid PIN verification response');
}

export function pinErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiClientError)) return fallback;
  if (error.status === 429) return 'Слишком много попыток. Попробуйте через минуту.';
  if (error.code === 'KIDS_PIN_INVALID') return 'Неверный PIN-код. Попробуйте ещё раз.';
  if (error.code === 'KIDS_PASSWORD_INVALID') return 'Неверный пароль от аккаунта.';
  return fallback;
}
