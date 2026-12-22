import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { DatabaseService } from '../../src/database/database.service';
import { FavoritesRepository } from '../../src/favorites/favorites.repository';
import { users } from '../../src/users/entities/user.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { itWithRollback } from '../postgres-transaction';

const describePostgres = process.env.FAVORITES_POSTGRES_TEST === '1' ? describe : describe.skip;

describePostgres('favorites with PostgreSQL', () => {
  itWithRollback('isolates users and makes batch writes idempotent', async (database, client) => {
    const repository = new FavoritesRepository({ db: database } as unknown as DatabaseService);
    const [firstUser, secondUser] = await database
      .insert(users)
      .values([
        {
          displayName: 'First probe',
          handle: `favorites_first_${randomUUID().slice(0, 8)}`,
          email: `favorites-first-${randomUUID()}@example.com`,
          passwordHash: 'unused',
        },
        {
          displayName: 'Second probe',
          handle: `favorites_second_${randomUUID().slice(0, 8)}`,
          email: `favorites-second-${randomUUID()}@example.com`,
          passwordHash: 'unused',
        },
      ])
      .returning({ id: users.id });
    if (!firstUser || !secondUser) throw new Error('Expected two persisted users');
    const sharedRef = `work_${randomUUID()}`;
    const firstOnlyRef = `work_${randomUUID()}`;
    await database.insert(mediaWorks).values([
      { mediaRef: sharedRef, type: 'movie', slug: `favorites-${randomUUID()}` },
      { mediaRef: firstOnlyRef, type: 'anime', slug: `favorites-${randomUUID()}` },
    ]);

    await repository.addMediaRefs(firstUser.id, [sharedRef, firstOnlyRef]);
    await repository.addMediaRefs(firstUser.id, [sharedRef]);
    await repository.addMediaRefs(secondUser.id, [sharedRef]);

    await expect(repository.findMediaRefsByUserId(firstUser.id)).resolves.toEqual(
      [firstOnlyRef, sharedRef].sort(),
    );
    await expect(repository.findMediaRefsByUserId(secondUser.id)).resolves.toEqual([sharedRef]);

    await repository.removeMediaRef(firstUser.id, sharedRef);
    await repository.removeMediaRef(firstUser.id, sharedRef);
    await expect(repository.findMediaRefsByUserId(firstUser.id)).resolves.toEqual([firstOnlyRef]);
    await expect(repository.findMediaRefsByUserId(secondUser.id)).resolves.toEqual([sharedRef]);

    await database.delete(users).where(eq(users.id, firstUser.id));
    const remaining = await client.query<{ count: string }>(
      'SELECT count(*) FROM favorites WHERE user_id = $1',
      [firstUser.id],
    );
    expect(remaining.rows[0].count).toBe('0');
  });
});
