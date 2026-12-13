import type { ProfileIdentityRemaining } from '../../users/profile-identity';
import type { SponsorFrame } from '../../users/sponsorship';

export class ProfileCountsDto {
  reviews!: number;
  comments!: number;
  ratings!: number;
  favorites!: number;
}

export class ProfileVisibilityDto {
  ratings!: boolean;
  favorites!: boolean;
}

export class PublicProfileCountsDto {
  reviews!: number;
  comments!: number;
  ratings!: number | null;
  favorites!: number | null;
}

export class PublicProfileDto {
  handle!: string;
  displayName!: string;
  isAdmin!: boolean;
  isSponsor?: true;
  avatarFrame?: SponsorFrame;
  avatarUrl!: string | null;
  bio!: string;
  joinedAt!: string;
  visibility!: ProfileVisibilityDto;
  counts!: PublicProfileCountsDto;
}

export class PrivateProfileDto {
  handle!: string;
  displayName!: string;
  isAdmin!: boolean;
  isSponsor?: true;
  avatarFrame?: SponsorFrame;
  sponsorUntil?: string | null;
  avatarUrl!: string | null;
  bio!: string;
  joinedAt!: string;
  visibility!: ProfileVisibilityDto;
  counts!: ProfileCountsDto;
  email!: string | null;
  emailVerified!: boolean;
  telegramLinked?: true;
  remainingChanges!: ProfileIdentityRemaining;
}

export class ProfileSettingsDto {
  ratingsVisibility!: 'public' | 'private';
  favoritesVisibility!: 'public' | 'private';
}

export class HandleAvailabilityDto {
  handle!: string;
  available!: boolean;
}
