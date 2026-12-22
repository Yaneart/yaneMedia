import { ConfigService } from '@nestjs/config';
import { SignedCursor } from '../../src/platform/http/signed-cursor';
import { ProfileCollectionCursorService } from '../../src/profile/profile-collection-cursor.service';
import { ProfileService } from '../../src/profile/profile.service';
import { ratings } from '../../src/ratings/entities/rating.entity';
import { randomUUID } from 'node:crypto';
import { inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { DatabaseService } from '../../src/database/database.service';
import { ProfileRepository } from '../../src/profile/profile.repository';
import { profileAssets } from '../../src/profile/profile-asset.entity';
import { users } from '../../src/users/entities/user.entity';
import { favorites } from '../../src/favorites/entities/favorite.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';

const describePostgres = process.env.PROFILE_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('profile with PostgreSQL', () => {
  let pool: Pool;
  let repository: ProfileRepository;
  const userIds: string[] = [];
  const assetIds: string[] = [];
  const mediaRefs: string[] = [];

  beforeAll(() => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    repository = new ProfileRepository({ db: drizzle(pool) } as unknown as DatabaseService);
  });

  afterAll(async () => {
    try {
      if (userIds.length > 0) await drizzle(pool).delete(users).where(inArray(users.id, userIds));
      if (assetIds.length > 0) {
        await drizzle(pool).delete(profileAssets).where(inArray(profileAssets.id, assetIds));
      }
      if (mediaRefs.length > 0) {
        await drizzle(pool).delete(mediaWorks).where(inArray(mediaWorks.mediaRef, mediaRefs));
      }
    } finally {
      await pool?.end();
    }
  });

  it('persists a complete patch atomically and lets only one concurrent handle claim win', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const created = await drizzle(pool)
      .insert(users)
      .values([
        {
          handle: `probe_a_${suffix}`,
          displayName: 'First profile probe',
          email: `profile-first-${suffix}@example.com`,
          passwordHash: 'unused',
        },
        {
          handle: `probe_b_${suffix}`,
          displayName: 'Second profile probe',
          email: `profile-second-${suffix}@example.com`,
          passwordHash: 'unused',
        },
      ])
      .returning({ id: users.id });
    userIds.push(...created.map(({ id }) => id));
    const [first, second] = created;
    if (!first || !second) throw new Error('Expected two profile probe users');

    await repository.update(first.id, {
      displayName: 'Updated atomically',
      bio: 'Profile biography',
      ratingsPublic: true,
      favoritesPublic: true,
    });
    await expect(repository.findById(first.id)).resolves.toMatchObject({
      displayName: 'Updated atomically',
      bio: 'Profile biography',
      ratingsPublic: true,
      favoritesPublic: true,
    });
    await expect(
      repository.findPublicByHandle(`PROBE_A_${suffix}`.toLowerCase()),
    ).resolves.toMatchObject({
      handle: `probe_a_${suffix}`,
      ratingsPublic: true,
      favoritesPublic: true,
      favoritesCount: 0,
      ratingsCount: 0,
    });

    const contestedHandle = `claimed_${suffix}`;
    const results = await Promise.allSettled([
      repository.update(first.id, { handle: contestedHandle }),
      repository.update(second.id, { handle: contestedHandle }),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    const claimed = await drizzle(pool)
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, [first.id, second.id]));
    expect(
      await Promise.all(claimed.map(({ id }) => repository.findById(id))).then((rows) =>
        rows.filter((row) => row?.handle === contestedHandle),
      ),
    ).toHaveLength(1);
  });

  it('counts changes independently and enforces the cap across concurrent edits', async () => {
    const suffix = randomUUID().slice(0, 8);
    const [user] = await drizzle(pool)
      .insert(users)
      .values({
        handle: `limit_${suffix}`,
        displayName: 'Original name',
        email: `profile-limit-${suffix}@example.com`,
        passwordHash: 'unused',
      })
      .returning();
    userIds.push(user.id);

    await expect(
      repository.update(user.id, { displayName: user.displayName, handle: user.handle }),
    ).resolves.toMatchObject({ displayNameChanges: 0, handleChanges: 0 });
    const results = await Promise.allSettled(
      ['First name', 'Second name', 'Third name'].map((displayName) =>
        repository.update(user.id, { displayName }),
      ),
    );
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      response: { code: 'PROFILE_IDENTITY_CHANGE_LIMIT' },
    });

    await expect(
      repository.update(user.id, { displayName: 'Another name', handle: `blocked_${suffix}` }),
    ).rejects.toMatchObject({ response: { code: 'PROFILE_IDENTITY_CHANGE_LIMIT' } });
    await expect(
      repository.update(user.id, { handle: `fresh_${suffix}`, bio: 'Still editable' }),
    ).resolves.toMatchObject({ displayNameChanges: 2, handleChanges: 1, bio: 'Still editable' });
    await repository.update(user.id, { handle: `last_${suffix}` });
    await expect(repository.update(user.id, { handle: `third_${suffix}` })).rejects.toMatchObject({
      response: { code: 'PROFILE_IDENTITY_CHANGE_LIMIT' },
    });
  });

  it('serializes avatar replacement and detaches the current asset before cleanup', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const [created] = await drizzle(pool)
      .insert(users)
      .values({
        handle: `avatar_${suffix}`,
        displayName: 'Avatar profile probe',
        email: `profile-avatar-${suffix}@example.com`,
        passwordHash: 'unused',
      })
      .returning({ id: users.id });
    if (!created) throw new Error('Expected an avatar profile probe user');
    userIds.push(created.id);

    const assets = Array.from({ length: 3 }, (_, index) => {
      const id = randomUUID();
      assetIds.push(id);
      return {
        id,
        objectKey: `avatar_${id}.webp`,
        mimeType: 'image/webp',
        width: 512,
        height: 512,
        byteSize: 100 + index,
        checksum: String(index).repeat(64),
      };
    });
    const [first, second, third] = assets;
    if (!first || !second || !third) throw new Error('Expected three avatar assets');

    await expect(repository.replaceAvatar(created.id, first)).resolves.toMatchObject({
      user: { avatarAssetId: first.id },
      previousAsset: undefined,
    });
    const replacements = await Promise.all([
      repository.replaceAvatar(created.id, second),
      repository.replaceAvatar(created.id, third),
    ]);
    expect(replacements.every(Boolean)).toBe(true);

    const current = await repository.findById(created.id);
    expect([second.id, third.id]).toContain(current?.avatarAssetId);
    const cleared = await repository.clearAvatar(created.id);
    expect(cleared?.user.avatarAssetId).toBeNull();
    expect(cleared?.previousAsset?.id).toBe(current?.avatarAssetId);
    await expect(repository.clearAvatar(created.id)).resolves.toMatchObject({
      user: { avatarAssetId: null },
      previousAsset: undefined,
    });

    await expect(
      Promise.all(assets.map(({ id }) => repository.deleteAssetIfUnreferenced(id))),
    ).resolves.toEqual([true, true, true]);
  });

  it.each(['favorites', 'ratings'] as const)(
    'paginates %s across equal and adjacent microseconds',
    async (collection) => {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
      const [created] = await drizzle(pool)
        .insert(users)
        .values({
          handle: `favorites_${suffix}`,
          displayName: 'Favorites profile probe',
          email: `profile-favorites-${suffix}@example.com`,
          passwordHash: 'unused',
          favoritesPublic: true,
          ratingsPublic: true,
        })
        .returning({ id: users.id });
      if (!created) throw new Error('Expected a favorites profile probe user');
      userIds.push(created.id);

      const refs = Array.from({ length: 21 }, () => `work_${randomUUID()}`).sort((left, right) =>
        right.localeCompare(left),
      );
      mediaRefs.push(...refs);
      await drizzle(pool)
        .insert(mediaWorks)
        .values(
          refs.map((mediaRef, index) => ({
            mediaRef,
            type: 'movie' as const,
            slug: `favorites-probe-${suffix}-${index}`,
          })),
        );

      const db = drizzle(pool);
      const rows = refs.map((mediaRef, index) => ({
        userId: created.id,
        mediaRef,
        time: sql`${index === 20 ? '2026-01-01T00:00:00.123457Z' : '2026-01-01T00:00:00.123456Z'}::timestamptz`,
      }));
      const isFavorite = collection === 'favorites';
      if (isFavorite) {
        await db
          .insert(favorites)
          .values(rows.map(({ time, ...row }) => ({ ...row, addedAt: time })));
      } else {
        await db
          .insert(ratings)
          .values(rows.map(({ time, ...row }) => ({ ...row, createdAt: time, value: 8 })));
      }
      const expected = (
        await pool.query<{ media_ref: string }>(
          isFavorite
            ? 'select media_ref from favorites where user_id=$1 order by added_at desc, media_ref desc'
            : 'select media_ref from ratings where user_id=$1 order by created_at desc, media_ref desc',
          [created.id],
        )
      ).rows.map((row) => row.media_ref);
      const config = new ConfigService({ CURSOR_SECRET: randomUUID() });
      const handle = `favorites_${suffix}`;
      const catalog = {
        resolveMediaRefs: (keys: string[]) =>
          Promise.resolve({
            matches: keys.map((mediaRef, requestIndex) => ({ requestIndex, item: { mediaRef } })),
          }),
      };
      const service = new ProfileService(
        repository,
        {} as never,
        {} as never,
        catalog as never,
        new ProfileCollectionCursorService(config),
      );
      async function page(limit: number, cursor?: string) {
        const query = { limit, cursor };
        if (isFavorite) {
          const { items, nextCursor } = await service.getPublicFavorites(handle, query);
          return { keys: items.map((item) => item.mediaRef), next: nextCursor };
        }
        const { items, nextCursor } = await service.getPublicRatings(handle, query);
        return { keys: items.map((item) => item.media.mediaRef), next: nextCursor };
      }
      expect(expected).toHaveLength(21);
      for (const limit of [20, 1]) {
        const first = await page(limit);
        expect(first.next).toBeTruthy();
        const second = await page(20, first.next!);
        expect([...first.keys, ...second.keys]).toEqual(expected);
        expect(second.next).toBeNull();
        const legacy = new SignedCursor(config).encode({
          version: 1,
          collection,
          handle,
          addedAt: '2026-01-01T00:00:00.123Z',
          mediaRef: first.keys.at(-1),
          expiresAt: Date.now() + 60000,
        });
        expect(await page(20, legacy)).toEqual(second);
        if (limit === 1) {
          await pool.query(
            isFavorite
              ? 'delete from favorites where user_id=$1 and media_ref=$2'
              : 'delete from ratings where user_id=$1 and media_ref=$2',
            [created.id, first.keys[0]],
          );
          expect(await page(20, first.next!)).toEqual(second);
          expect(await page(20, legacy)).toEqual({ keys: [], next: null });
        }
      }
    },
  );
});
