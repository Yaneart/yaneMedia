import { apiRequest } from '@/shared/api';

export type ReleaseNotification = {
  id: string;
  mediaRef: string;
  slug: string;
  event: 'movie-soon' | 'movie-today' | 'episode-tomorrow';
  title: string;
  posterUrl: string | null;
  releaseDate: string;
  season: number | null;
  episode: number | null;
  createdAt: string;
  readAt: string | null;
};

type InboxPage = {
  items: ReleaseNotification[];
  next: string | null;
  unreadCount: number;
  latestDelivery: { id: string; createdAt: string } | null;
};

const path = '/release-notifications';

export const getReleaseInbox = (before: string | null, signal: AbortSignal) =>
  apiRequest<InboxPage>(before ? `${path}?before=${encodeURIComponent(before)}` : path, {
    credentials: 'include',
    signal,
  });

export const getReleaseNotificationSetting = (signal: AbortSignal) =>
  apiRequest<{ enabled: boolean; muted: string[] }>(`${path}/settings`, {
    credentials: 'include',
    signal,
  });

export function setReleaseNotificationSetting(enabled: boolean) {
  return apiRequest<{ enabled: boolean; muted: string[] }>(`${path}/settings`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify({ enabled }),
  });
}

function post<T>(suffix: string) {
  return apiRequest<T>(`${path}/${suffix}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1' },
  });
}

export const markReleaseNotificationRead = (id?: string) =>
  post<void>(id ? `${encodeURIComponent(id)}/read` : 'read');
export const clearReleaseNotifications = () => post<{ token: string }>('clear');
export const undoReleaseNotificationClear = (token: string) =>
  post<void>(`clear/${encodeURIComponent(token)}/undo`);

export function setNotificationChannel(change: { channel: string; enabled: boolean }) {
  return apiRequest<{ enabled: boolean; muted: string[] }>(`${path}/channels`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify(change),
  });
}
