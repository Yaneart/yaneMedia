import type { MediaSummary } from '@/entities/media';
import type { CursorPage } from '@/shared/api';
import type { SponsorFrame } from './sponsorship';

export function getProfileInitial(displayName: string, handle: string): string {
  const source = displayName.trim() || handle.trim();
  return Array.from(source)[0]?.toLocaleUpperCase('ru-RU') ?? '?';
}

export type ProfileVisibility = {
  ratings: boolean;
  favorites: boolean;
};

export type ProfileCounts = {
  reviews: number;
  comments: number;
  ratings: number;
  favorites: number;
};

export type PublicProfile = {
  handle: string;
  displayName: string;
  isAdmin?: boolean;
  isSponsor?: boolean;
  avatarFrame?: SponsorFrame;
  avatarUrl: string | null;
  bio: string;
  joinedAt: string;
  visibility: ProfileVisibility;
  counts: Omit<ProfileCounts, 'ratings' | 'favorites'> & {
    ratings: number | null;
    favorites: number | null;
  };
};

export type PrivateProfile = Omit<PublicProfile, 'counts'> & {
  counts: ProfileCounts;
  email: string | null;
  emailVerified: boolean;
  telegramLinked?: true;
  sponsorUntil?: string | null;
  remainingChanges: { displayName: number | null; handle: number | null };
};

export function hasVerifiedAccount(profile?: PrivateProfile): boolean | undefined {
  return profile && Boolean(profile.emailVerified || profile.telegramLinked);
}

export type ProfileSettings = {
  ratingsVisibility: 'public' | 'private';
  favoritesVisibility: 'public' | 'private';
};

export type UpdateProfilePayload = {
  displayName?: string;
  handle?: string;
  bio?: string;
};

export type UpdateProfileSettingsPayload = Partial<ProfileSettings>;

export type ProfileRating = {
  media: MediaSummary;
  value: number;
  createdAt: string;
  updatedAt: string;
};

export type ProfileMediaPage = CursorPage<MediaSummary>;
export type ProfileRatingPage = CursorPage<ProfileRating>;
