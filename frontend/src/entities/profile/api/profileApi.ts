import { mapMediaSummary } from '@/entities/media';
import { apiRequest, createCursorSearch, mapCursorPage } from '@/shared/api';
import { API_BASE_URL } from '@/shared/api/apiConfig';
import type { SponsorFrame } from '../model/sponsorship';
import type {
  PrivateProfile,
  ProfileMediaPage,
  ProfileRatingPage,
  ProfileSettings,
  PublicProfile,
  UpdateProfilePayload,
  UpdateProfileSettingsPayload,
} from '../model/profile';
import type {
  PrivateProfileDto,
  ProfileMediaPageDto,
  ProfileRatingDto,
  ProfileRatingPageDto,
  ProfileSettingsDto,
  PublicProfileDto,
} from './profileDto';

export function mapAvatarUrl(url: string | null): string | null {
  return url?.startsWith('/') ? new URL(url, API_BASE_URL).toString() : url;
}

function mapPublicProfile(dto: PublicProfileDto): PublicProfile {
  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

function mapProfileRating(dto: ProfileRatingDto) {
  return { ...dto, media: mapMediaSummary(dto.media) };
}

export async function getPrivateProfile(signal?: AbortSignal): Promise<PrivateProfile> {
  const dto = await apiRequest<PrivateProfileDto>('/profile', {
    credentials: 'include',
    signal,
  });
  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

export function getProfileSettings(signal?: AbortSignal): Promise<ProfileSettings> {
  return apiRequest<ProfileSettingsDto>('/profile/settings', {
    credentials: 'include',
    signal,
  });
}

export async function updateProfile(payload: UpdateProfilePayload): Promise<PrivateProfile> {
  const dto = await apiRequest<PrivateProfileDto>('/profile', {
    method: 'PATCH',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-YaneMedia-CSRF': '1',
    },
    body: JSON.stringify(payload),
  });

  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

export async function updateProfileAvatar(avatar: File): Promise<PrivateProfile> {
  const body = new FormData();
  body.append('avatar', avatar);

  const dto = await apiRequest<PrivateProfileDto>('/profile/avatar', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1' },
    body,
  });

  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

export async function updateAvatarFrame(frame: SponsorFrame | null): Promise<PrivateProfile> {
  const dto = await apiRequest<PrivateProfileDto>('/profile/avatar-frame', {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
    body: JSON.stringify({ frame }),
  });
  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

export async function deleteProfileAvatar(): Promise<PrivateProfile> {
  const dto = await apiRequest<PrivateProfileDto>('/profile/avatar', {
    method: 'DELETE',
    credentials: 'include',
    headers: { 'X-YaneMedia-CSRF': '1' },
  });

  return { ...dto, avatarUrl: mapAvatarUrl(dto.avatarUrl) };
}

export function updateProfileSettings(
  payload: UpdateProfileSettingsPayload,
): Promise<ProfileSettings> {
  return apiRequest<ProfileSettingsDto>('/profile/settings', {
    method: 'PATCH',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-YaneMedia-CSRF': '1',
    },
    body: JSON.stringify(payload),
  });
}

export type ProfileSearchResult = Pick<
  PublicProfile,
  'handle' | 'displayName' | 'avatarUrl' | 'isAdmin'
>;

export async function searchPublicProfiles(query: string, signal?: AbortSignal) {
  const items = await apiRequest<ProfileSearchResult[]>(
    `/profiles?${new URLSearchParams({ q: query })}`,
    { signal },
  );
  return items.map((item) => ({ ...item, avatarUrl: mapAvatarUrl(item.avatarUrl) }));
}

export async function getPublicProfile(
  handle: string,
  signal?: AbortSignal,
): Promise<PublicProfile> {
  return mapPublicProfile(
    await apiRequest<PublicProfileDto>(`/profiles/${encodeURIComponent(handle)}`, { signal }),
  );
}

export async function getPublicFavorites(
  handle: string,
  cursor: string | null,
  limit: number,
  signal?: AbortSignal,
): Promise<ProfileMediaPage> {
  const search = createCursorSearch(cursor, limit);
  const dto = await apiRequest<ProfileMediaPageDto>(
    `/profiles/${encodeURIComponent(handle)}/favorites?${search}`,
    { signal },
  );
  return mapCursorPage(dto, mapMediaSummary);
}

export async function getProfileRatings(
  owner: { kind: 'private' } | { kind: 'public'; handle: string },
  cursor: string | null,
  limit: number,
  signal?: AbortSignal,
): Promise<ProfileRatingPage> {
  const path =
    owner.kind === 'private'
      ? '/profile/ratings'
      : `/profiles/${encodeURIComponent(owner.handle)}/ratings`;
  const dto = await apiRequest<ProfileRatingPageDto>(
    `${path}?${createCursorSearch(cursor, limit)}`,
    { credentials: owner.kind === 'private' ? 'include' : 'same-origin', signal },
  );
  return mapCursorPage(dto, mapProfileRating);
}
