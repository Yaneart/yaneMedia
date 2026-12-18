import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '../../src/database/database.service';
import { userBlocks } from '../../src/friends/friendship.entity';
import { mediaWorks } from '../../src/media/registry/media-registry.schema';
import { mediaComments } from '../../src/media-comments/entities/media-comment.entity';
import { MediaCommentsRepository } from '../../src/media-comments/media-comments.repository';
import { users } from '../../src/users/entities/user.entity';

const url = process.env.COMMENTS_TEST_DATABASE_URL;
(url ? it : it.skip)(
  'delivers replies only to the intended author and respects visibility',
  async () => {
    const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
    const repo = new MediaCommentsRepository(db);
    const a = randomUUID(),
      b = randomUUID(),
      c = randomUUID();
    const media = 'work_' + randomUUID();
    try {
      await db.db.insert(users).values(
        [a, b, c].map((id) => ({
          id,
          displayName: 'Test',
          handle: 'test_' + id.slice(0, 8),
          email: id + '@example.test',
          passwordHash: 'test',
        })),
      );
      await db.db.insert(mediaWorks).values({ mediaRef: media, slug: media, type: 'movie' });
      const root = await repo.create(media, a, 'root');
      await repo.create(media, a, 'self', root?.commentId);
      const first = await repo.create(media, b, 'first', root?.commentId);
      const nested = await repo.create(media, c, 'nested', first?.commentId);
      expect((await repo.replies(a)).count).toBe(1);
      await repo.readReplies(c, nested?.commentId);
      expect(await repo.replies(b)).toMatchObject({ count: 1, items: [{ preview: 'nested' }] });
      await db.db.insert(userBlocks).values({ blockerId: b, blockedId: c });
      expect((await repo.replies(b)).count).toBe(0);
      await repo.create(media, c, 'blocked', first?.commentId);
      await db.db.delete(userBlocks).where(eq(userBlocks.blockerId, b));
      expect((await repo.replies(b)).count).toBe(1);
      await repo.readReplies(b, nested?.commentId);
      expect((await repo.replies(b)).count).toBe(0);
      await db.db
        .update(mediaComments)
        .set({ deletedAt: new Date() })
        .where(eq(mediaComments.commentId, first!.commentId));
      expect((await repo.replies(a)).count).toBe(0);
    } finally {
      await db.db.delete(mediaWorks).where(eq(mediaWorks.mediaRef, media));
      await db.db.delete(users).where(inArray(users.id, [a, b, c]));
      await db.onApplicationShutdown();
    }
  },
);
