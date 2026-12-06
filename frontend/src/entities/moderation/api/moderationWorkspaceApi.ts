import { apiRequest } from '@/shared/api';
import type {
  AdminReport,
  AdminUser,
  ModerationEvent,
  ModerationInboxData,
  ModerationPage,
  ModerationPreview,
  ProfileModerationField,
} from '../model/moderation';

function get<T>(path: string, params: URLSearchParams, signal?: AbortSignal) {
  return apiRequest<T>(`${path}?${params}`, { credentials: 'include', signal });
}

export function getAdminReports(
  status: AdminReport['status'],
  cursor: string | null,
  signal?: AbortSignal,
) {
  return get<{ items: AdminReport[]; nextCursor: string | null }>(
    '/admin/reports',
    new URLSearchParams({ status, ...(cursor ? { cursor } : {}) }),
    signal,
  );
}

export function getHiddenPublications(offset: number, signal?: AbortSignal) {
  return get<ModerationPage<ModerationPreview>>(
    '/admin/hidden-publications',
    new URLSearchParams({ offset: String(offset) }),
    signal,
  );
}

export function getModerationEvents(offset: number, signal?: AbortSignal, userId?: string) {
  const path = userId
    ? `/admin/users/${encodeURIComponent(userId)}/moderation-events`
    : '/admin/moderation-events';
  return get<ModerationPage<ModerationEvent>>(
    path,
    new URLSearchParams({ offset: String(offset) }),
    signal,
  );
}

export function searchAdminUsers(query: string, signal?: AbortSignal) {
  return get<AdminUser[]>('/admin/users', new URLSearchParams({ q: query }), signal);
}

export function getAdminUser(userId: string, signal?: AbortSignal) {
  return apiRequest<AdminUser>(`/admin/users/${encodeURIComponent(userId)}`, {
    credentials: 'include',
    signal,
  });
}

export function getModerationInbox(signal?: AbortSignal) {
  return apiRequest<ModerationInboxData>('/moderation/inbox', { credentials: 'include', signal });
}

function post(path: string, body: object) {
  return apiRequest<void>(path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify(body),
  });
}

export function decideAdminReport(
  reportId: string,
  action: 'resolve' | 'reject' | 'hide-and-resolve',
  decision: string,
) {
  return post(`/admin/reports/${encodeURIComponent(reportId)}/${action}`, { decision });
}

export function setAdminPostingRestriction(userId: string, days: number, decision: string) {
  return post(`/admin/users/${encodeURIComponent(userId)}/posting-restriction`, { days, decision });
}

export function removeAdminProfileField(
  userId: string,
  field: ProfileModerationField,
  decision: string,
) {
  return post(`/admin/users/${encodeURIComponent(userId)}/profile-field`, { field, decision });
}
