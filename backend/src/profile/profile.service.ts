import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { User } from '../users/entities/user.entity';
import { remainingIdentityChanges } from '../users/profile-identity';
import { isSponsor } from '../users/sponsorship';
import type { MediaSummaryDto } from '../media/dto/media-summary.dto';
import { MediaCatalogService } from '../media/catalog/media-catalog.service';
import { AppLogger } from '../platform/logging/app-logger';
import type {
  HandleAvailabilityDto,
  PrivateProfileDto,
  ProfileSettingsDto,
  PublicProfileDto,
} from './dto/profile.dto';
import type { CursorPageDto, PublicRatingDto } from './dto/public-profile-collection.dto';
import type { PublicProfileCollectionQueryDto } from './dto/public-profile-collection-query.dto';
import type { UpdateProfileDto } from './dto/update-profile.dto';
import type { UpdateProfileSettingsDto } from './dto/update-profile-settings.dto';
import { ProfileRepository, type ProfileUpdate } from './profile.repository';
import { ProfileAssetStore } from './profile-asset.store';
import { isHandleAllowed, normalizeHandle } from '../users/handle';
import { ProfileCollectionCursorService } from './profile-collection-cursor.service';
import { rethrowProfileWriteError } from './profile-write-error';

export type UploadedAvatar = {
  buffer: Buffer;
  mimetype: string;
};

@Injectable()
export class ProfileService {
  constructor(
    private readonly profileRepository: ProfileRepository,
    private readonly profileAssetStore: ProfileAssetStore,
    private readonly logger: AppLogger,
    private readonly mediaCatalogService: MediaCatalogService,
    private readonly cursorService: ProfileCollectionCursorService,
  ) {}

  async getProfile(userId: string): Promise<PrivateProfileDto> {
    const [user, favoritesCount, ratingsCount, reviewsCount, commentsCount] = await Promise.all([
      this.requireUser(userId),
      this.profileRepository.countFavorites(userId),
      this.profileRepository.countRatings(userId),
      this.profileRepository.countReviews(userId),
      this.profileRepository.countComments(userId),
    ]);

    return toPrivateProfile(user, favoritesCount, ratingsCount, reviewsCount, commentsCount);
  }

  async searchPublicProfiles(query: string) {
    return (await this.profileRepository.searchPublicProfiles(query)).map(
      ({ handle, displayName, avatarAssetId, role }) => ({
        handle,
        displayName,
        isAdmin: role === 'admin',
        avatarUrl: avatarAssetId ? `/api/v1/profile-assets/avatar_${avatarAssetId}.webp` : null,
      }),
    );
  }

  async getPublicProfile(rawHandle: string): Promise<PublicProfileDto> {
    const handle = normalizeHandle(rawHandle);
    const profile = isHandleAllowed(handle)
      ? await this.profileRepository.findPublicByHandle(handle)
      : undefined;
    if (!profile) {
      throw new NotFoundException({
        code: 'PROFILE_NOT_FOUND',
        message: 'Публичный профиль не найден',
      });
    }

    return {
      handle: profile.handle,
      displayName: profile.displayName,
      isAdmin: profile.role === 'admin',
      ...profileSponsorship(profile),
      avatarUrl: profile.avatarAssetId
        ? `/api/v1/profile-assets/avatar_${profile.avatarAssetId}.webp`
        : null,
      bio: profile.bio,
      joinedAt: profile.createdAt.toISOString(),
      visibility: {
        ratings: profile.ratingsPublic,
        favorites: profile.favoritesPublic,
      },
      counts: {
        reviews: profile.reviewsCount,
        comments: profile.commentsCount,
        ratings: profile.ratingsCount,
        favorites: profile.favoritesCount,
      },
    };
  }

  async getPublicFavorites(
    rawHandle: string,
    query: PublicProfileCollectionQueryDto,
  ): Promise<CursorPageDto<MediaSummaryDto>> {
    const owner = await this.requirePublicCollectionOwner(rawHandle, 'favorites');
    const boundary = query.cursor
      ? this.cursorService.decode(query.cursor, 'favorites', owner.handle, owner.id)
      : undefined;
    const rows = await this.profileRepository.findPublicFavoritesPage(
      owner.id,
      boundary,
      query.limit + 1,
    );
    const hasNextPage = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const resolution = await this.mediaCatalogService.resolveMediaRefs(
      pageRows.map(({ mediaRef }) => mediaRef),
    );
    const items = resolution.matches
      .sort((left, right) => left.requestIndex - right.requestIndex)
      .map(({ item }) => item);
    if ((await this.requirePublicCollectionOwner(owner.handle, 'favorites')).id !== owner.id)
      throwProfileNotFound();
    const last = pageRows.at(-1);

    return {
      items,
      nextCursor:
        hasNextPage && last
          ? this.cursorService.encode('favorites', owner.handle, last, owner.id)
          : null,
    };
  }

  async getPublicRatings(
    rawHandle: string,
    query: PublicProfileCollectionQueryDto,
  ): Promise<CursorPageDto<PublicRatingDto>> {
    const owner = await this.requirePublicCollectionOwner(rawHandle, 'ratings');
    const page = await this.getRatingsPage(owner.id, query, owner.handle);
    if ((await this.requirePublicCollectionOwner(owner.handle, 'ratings')).id !== owner.id)
      throwProfileNotFound();
    return page;
  }

  getOwnRatings(
    userId: string,
    query: PublicProfileCollectionQueryDto,
  ): Promise<CursorPageDto<PublicRatingDto>> {
    return this.getRatingsPage(userId, query);
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<PrivateProfileDto> {
    requireChanges(dto);

    return this.updateAndRead(userId, dto);
  }

  async setAvatarFrame(userId: string, frame: User['avatarFrame']): Promise<PrivateProfileDto> {
    const user = await this.profileRepository.setAvatarFrame(userId, frame);
    if (!user) {
      throw new ForbiddenException({
        code: 'SPONSOR_REQUIRED',
        message: 'Рамки аватара доступны при активном статусе «Спонсор».',
      });
    }
    return this.toPrivateProfileWithCounts(user);
  }

  async getSettings(userId: string): Promise<ProfileSettingsDto> {
    return toSettings(await this.requireUser(userId));
  }

  async updateSettings(userId: string, dto: UpdateProfileSettingsDto): Promise<ProfileSettingsDto> {
    requireChanges(dto);
    const user = await this.updateUser(userId, {
      ...(dto.ratingsVisibility ? { ratingsPublic: dto.ratingsVisibility === 'public' } : {}),
      ...(dto.favoritesVisibility ? { favoritesPublic: dto.favoritesVisibility === 'public' } : {}),
    });

    return toSettings(user);
  }

  async getHandleAvailability(userId: string, handle: string): Promise<HandleAvailabilityDto> {
    return {
      handle,
      available: await this.profileRepository.isHandleAvailable(handle, userId),
    };
  }

  async updateAvatar(userId: string, upload: UploadedAvatar): Promise<PrivateProfileDto> {
    const asset = await this.profileAssetStore.save(upload.buffer, upload.mimetype);
    let change: Awaited<ReturnType<ProfileRepository['replaceAvatar']>>;
    try {
      change = await this.profileRepository.replaceAvatar(userId, asset);
    } catch (error: unknown) {
      await this.profileAssetStore.delete(asset.objectKey).catch(() => undefined);
      throw error;
    }

    if (!change) {
      await this.profileAssetStore.delete(asset.objectKey).catch(() => undefined);
      throw new Error('Authenticated user no longer exists');
    }

    await this.cleanupPreviousAsset(change.previousAsset);
    return this.toPrivateProfileWithCounts(change.user);
  }

  async deleteAvatar(userId: string): Promise<PrivateProfileDto> {
    const change = await this.profileRepository.clearAvatar(userId);
    if (!change) throw new Error('Authenticated user no longer exists');

    await this.cleanupPreviousAsset(change.previousAsset);
    return this.toPrivateProfileWithCounts(change.user);
  }

  private async updateAndRead(userId: string, changes: ProfileUpdate): Promise<PrivateProfileDto> {
    const user = await this.updateUser(userId, changes);
    return this.toPrivateProfileWithCounts(user);
  }

  private async toPrivateProfileWithCounts(user: User): Promise<PrivateProfileDto> {
    const [favoritesCount, ratingsCount, reviewsCount, commentsCount] = await Promise.all([
      this.profileRepository.countFavorites(user.id),
      this.profileRepository.countRatings(user.id),
      this.profileRepository.countReviews(user.id),
      this.profileRepository.countComments(user.id),
    ]);
    return toPrivateProfile(user, favoritesCount, ratingsCount, reviewsCount, commentsCount);
  }

  private async getRatingsPage(
    userId: string,
    query: PublicProfileCollectionQueryDto,
    publicHandle?: string,
  ): Promise<CursorPageDto<PublicRatingDto>> {
    const cursorOwner = publicHandle ?? `owner:${userId}`;
    const publicOwnerId = publicHandle ? userId : undefined;
    const boundary = query.cursor
      ? this.cursorService.decode(query.cursor, 'ratings', cursorOwner, publicOwnerId)
      : undefined;
    const rows = await this.profileRepository.findRatingsPage(userId, boundary, query.limit + 1);
    const hasNextPage = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const resolution = await this.mediaCatalogService.resolveMediaRefs(
      pageRows.map(({ mediaRef }) => mediaRef),
    );
    const items = resolution.matches
      .sort((left, right) => left.requestIndex - right.requestIndex)
      .map(({ item, requestIndex }) => {
        const row = pageRows[requestIndex];
        return {
          media: item,
          value: row.value,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      });
    const last = pageRows.at(-1);

    return {
      items,
      nextCursor:
        hasNextPage && last
          ? this.cursorService.encode(
              'ratings',
              cursorOwner,
              {
                addedAt: last.addedAt,
                mediaRef: last.mediaRef,
              },
              publicOwnerId,
            )
          : null,
    };
  }

  private async updateUser(userId: string, changes: ProfileUpdate): Promise<User> {
    try {
      const user = await this.profileRepository.update(userId, changes);
      if (!user) throw new Error('Authenticated user no longer exists');
      return user;
    } catch (error: unknown) {
      rethrowProfileWriteError(error);
    }
  }

  private async requireUser(userId: string): Promise<User> {
    const user = await this.profileRepository.findById(userId);
    if (!user) throw new Error('Authenticated user no longer exists');
    return user;
  }

  private async requirePublicCollectionOwner(
    rawHandle: string,
    collection: 'favorites' | 'ratings',
  ) {
    const handle = normalizeHandle(rawHandle);
    const owner = isHandleAllowed(handle)
      ? await this.profileRepository.findPublicCollectionOwner(handle)
      : undefined;
    if (!owner || !owner[collection === 'favorites' ? 'favoritesPublic' : 'ratingsPublic']) {
      throwProfileNotFound();
    }
    return owner;
  }

  private async cleanupPreviousAsset(
    asset: Awaited<ReturnType<ProfileRepository['findAssetByObjectKey']>>,
  ): Promise<void> {
    if (!asset) return;

    try {
      if (await this.profileRepository.deleteAssetIfUnreferenced(asset.id)) {
        await this.profileAssetStore.delete(asset.objectKey);
      }
    } catch {
      this.logger.logUnexpectedError('ProfileService.cleanupPreviousAsset');
    }
  }
}

function throwProfileNotFound(): never {
  throw new NotFoundException({
    code: 'PROFILE_NOT_FOUND',
    message: 'Публичный профиль не найден',
  });
}

function requireChanges(dto: object): void {
  if (Object.keys(dto).length === 0) {
    throw new BadRequestException('Укажите хотя бы одно поле для изменения');
  }
}

function toPrivateProfile(
  user: User,
  favoritesCount: number,
  ratingsCount: number,
  reviewsCount: number,
  commentsCount: number,
): PrivateProfileDto {
  const sponsorship = profileSponsorship(user);
  return {
    handle: user.handle,
    displayName: user.displayName,
    isAdmin: user.role === 'admin',
    ...sponsorship,
    ...(sponsorship.isSponsor ? { sponsorUntil: user.sponsorUntil?.toISOString() ?? null } : {}),
    avatarUrl: user.avatarAssetId
      ? `/api/v1/profile-assets/avatar_${user.avatarAssetId}.webp`
      : null,
    bio: user.bio,
    joinedAt: user.createdAt.toISOString(),
    visibility: {
      ratings: user.ratingsPublic,
      favorites: user.favoritesPublic,
    },
    counts: {
      reviews: reviewsCount,
      comments: commentsCount,
      ratings: ratingsCount,
      favorites: favoritesCount,
    },
    email: user.email,
    emailVerified: user.emailVerifiedAt !== null,
    ...(user.telegramSubject ? { telegramLinked: true as const } : {}),
    remainingChanges: remainingIdentityChanges(user),
  };
}

function profileSponsorship(
  user: Pick<User, 'sponsorSince' | 'sponsorUntil' | 'avatarFrame'>,
): Pick<PublicProfileDto, 'isSponsor' | 'avatarFrame'> {
  return isSponsor(user)
    ? { isSponsor: true as const, ...(user.avatarFrame ? { avatarFrame: user.avatarFrame } : {}) }
    : {};
}

function toSettings(user: User): ProfileSettingsDto {
  return {
    ratingsVisibility: user.ratingsPublic ? 'public' : 'private',
    favoritesVisibility: user.favoritesPublic ? 'public' : 'private',
  };
}
