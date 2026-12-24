import { ConfigService } from '@nestjs/config';
import { MediaCommentCursorService } from '../../../src/media-comments/media-comment-cursor.service';
import { MediaCommentsRepository } from '../../../src/media-comments/media-comments.repository';
import { MediaCommentsService } from '../../../src/media-comments/media-comments.service';
import { mediaComments } from '../../../src/media-comments/entities/media-comment.entity';
import { FriendsService } from '../../../src/friends/friends.service';
import type { FriendsSocket } from '../../../src/friends/friends.socket';
import { friendships } from '../../../src/friends/friendship.entity';
import {
  telegramBotAccounts,
  telegramBotMutes,
} from '../../../src/telegram-bot/telegram-bot.schema';
import { ContinueWatchingRepository } from '../../../src/continue-watching/continue-watching.repository';
import { FavoritesRepository } from '../../../src/favorites/favorites.repository';
import { RatingsRepository } from '../../../src/ratings/ratings.repository';
import { ReviewsRepository } from '../../../src/reviews/reviews.repository';
import { ReleaseNotificationsService } from '../../../src/release-notifications/release-notifications.service';
import { releaseNotifications } from '../../../src/release-notifications/release-notification.entity';
import {
  canonicalizeUserMedia,
  canonicalizeUserMediaInTransaction,
} from '../../../src/user-media/user-media-canonicalization';
import { UserMediaCanonicalizationService } from '../../../src/user-media/user-media-canonicalization.service';
import type { MediaCatalogService } from '../../../src/media/catalog/media-catalog.service';
import { HistoryService } from '../../../src/history/history.service';
import { FavoritesService } from '../../../src/favorites/favorites.service';
import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, type QueryConfig } from 'pg';
import type { DatabaseService } from '../../../src/database/database.service';
import { HistoryRepository } from '../../../src/history/history.repository';
import { historyItems } from '../../../src/history/entities/history-item.entity';
import { MediaRegistryService } from '../../../src/media/registry/media-registry.service';
import { mediaWorks } from '../../../src/media/registry/media-registry.schema';
import { users } from '../../../src/users/entities/user.entity';

const describePostgres =
  process.env.MEDIA_REGISTRY_POSTGRES_TEST === '1' ? describe : describe.skip;
const service = (client: Client) => ({ db: drizzle(client) }) as unknown as DatabaseService;

// Pause after PostgreSQL has returned the rows, before Drizzle consumes them.
function afterQuery(client: Client, pattern: RegExp, action: () => Promise<void>) {
  const query: Client['query'] = client.query.bind(client) as Client['query'];
  client.query = (async (config: string | QueryConfig, values?: unknown[]) => {
    const result = await query(config, values);
    if (pattern.test(typeof config === 'string' ? config : config.text)) {
      client.query = query;
      await action();
    }
    return result;
  }) as Client['query'];
}

describePostgres('concurrent user media merge', () => {
  let first: Client, second: Client, registry: MediaRegistryService, history: HistoryRepository;
  let peerId: string, userId: string, source: string, target: string, id: string;
  let pending: Promise<unknown> | undefined;
  const refs: string[] = [];
  const merge = () =>
    registry.resolveOrMergeVerified({
      type: 'anime',
      ids: { aniList: id, imdb: 'tt' + id },
      title: id,
    });

  beforeEach(async () => {
    pending = undefined;
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const options = { connectionString: process.env.DATABASE_URL, statement_timeout: 3500 };
    first = new Client(options);
    second = new Client(options);
    await Promise.all([first.connect(), second.connect()]);
    registry = new MediaRegistryService(service(first));
    history = new HistoryRepository(service(second));
    id = String(randomInt(1000000000, 9999999999));
    target = (await registry.resolveOrCreate({ type: 'anime', ids: { aniList: id }, title: id }))
      .mediaRef;
    source = (
      await registry.resolveOrCreate({ type: 'series', ids: { imdb: 'tt' + id }, title: id })
    ).mediaRef;
    refs.push(source, target);
    const [user] = await drizzle(first)
      .insert(users)
      .values({
        handle: 'merge_' + id,
        displayName: 'Merge',
        email: randomUUID() + '@example.com',
        passwordHash: 'unused',
      })
      .returning();
    userId = user.id;
    const [peer] = await drizzle(first)
      .insert(users)
      .values({
        handle: 'peer_' + id,
        displayName: 'Peer',
        email: randomUUID() + '@example.com',
        passwordHash: 'unused',
        emailVerifiedAt: new Date(),
      })
      .returning();
    peerId = peer.id;
    await drizzle(first)
      .insert(historyItems)
      .values({ userId, mediaRef: source, openedAt: new Date('2025-01-01') });
  });

  afterEach(async () => {
    try {
      await pending?.catch(() => {});
      await first.query('delete from reviews where user_id=$1', [userId]);
      await drizzle(first)
        .delete(users)
        .where(inArray(users.id, [userId, peerId]));
      await drizzle(first)
        .delete(mediaWorks)
        .where(inArray(mediaWorks.mediaRef, refs.splice(0)));
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  });

  function lists() {
    const queries: string[] = [];
    const db = drizzle(first, {
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    const database = { db } as unknown as DatabaseService;
    const canonical = new UserMediaCanonicalizationService(
      database,
      new MediaRegistryService(database),
      {} as MediaCatalogService,
    );
    return {
      db,
      queries,
      canonical,
      openings: new HistoryService(new HistoryRepository(database), canonical),
      favorites: new FavoritesService(new FavoritesRepository(database), canonical),
    };
  }

  it.each([0, 100, 207])('batches list reads and mutation responses for %i works', async (size) => {
    const { queries, openings, favorites } = lists();
    const keys = Array.from({ length: size }, () => 'work_' + randomUUID()).sort();
    if (size) {
      refs.push(...keys);
      await drizzle(first)
        .insert(mediaWorks)
        .values(keys.map((mediaRef) => ({ mediaRef, slug: mediaRef, type: 'movie' as const })));
      await drizzle(first)
        .insert(historyItems)
        .values(keys.map((mediaRef) => ({ userId: peerId, mediaRef })));
      await new FavoritesRepository(service(second)).addMediaRefs(peerId, keys);
    }
    const reads = 2 + Math.ceil(size / 100);
    expect((await openings.listEntries(peerId)).map((row) => row.mediaRef)).toEqual(keys);
    expect(queries.splice(0)).toHaveLength(reads);
    expect(await favorites.listMediaRefs(peerId)).toEqual(keys);
    expect(queries.splice(0)).toHaveLength(reads);
    if (!size) return;

    const last = keys[size - 1];
    expect((await openings.recordOpening(peerId, last)).map((row) => row.mediaRef)).toEqual([
      last,
      ...keys.slice(0, -1),
    ]);
    // One lookup before the write, then BEGIN, lock, redirect check, INSERT and COMMIT.
    expect(queries.splice(0)).toHaveLength(1 + 5 + reads);
    expect(await favorites.addMediaRefs(peerId, [...keys, last])).toEqual(keys);
    expect(queries).toHaveLength(Math.ceil(size / 100) + 5 + reads);
  });

  it('returns concurrent changes even when all first-read refs were canonical', async () => {
    const { openings, favorites } = lists();
    afterQuery(first, /from "history_items"/, () => history.upsert(userId, target));
    expect((await openings.listEntries(userId)).map((row) => row.mediaRef)).toEqual([
      target,
      source,
    ]);
    afterQuery(first, /from "favorites"/, () =>
      new FavoritesRepository(service(second)).addMediaRefs(userId, [target]),
    );
    expect(await favorites.listMediaRefs(userId)).toEqual([target]);
  });

  it('preserves input order across mixed aliases, slugs, duplicates and redirects', async () => {
    const { canonical } = lists();
    const slug = (await registry.resolve(source))!.slug;
    await merge();
    const locators = [source, 'IMDB:TT' + id, slug, target, 'anilist:00' + id];
    expect([...(await canonical.canonicalize(userId, [...locators, 'unknown', source]))]).toEqual(
      locators.map((locator) => [locator, target]),
    );
  });

  it.each([true, false])(
    'groups duplicate moves and ignores self mappings (existing transaction %s)',
    async (existing) => {
      const { db, queries } = lists();
      const move = { sourceMediaRef: source, canonicalMediaRef: target };
      const self = { sourceMediaRef: target, canonicalMediaRef: target };
      const run = (pairs: (typeof move)[]) =>
        existing
          ? db.transaction((tx) => canonicalizeUserMediaInTransaction(tx, pairs, userId))
          : canonicalizeUserMedia(db, pairs, userId);
      await run([]);
      await run([self]);
      expect(queries.splice(0)).toHaveLength(existing ? 4 : 0);
      await run([move, self, move]);
      expect(queries.filter((q) => q.includes('delete from "history_items"'))).toHaveLength(1);
      expect((await history.findByUserId(userId)).map((row) => row.mediaRef)).toEqual([target]);
    },
  );

  it('rejects broken and cyclic redirect chains in a batch', async () => {
    await merge();
    await first.query('update media_works set redirect_media_ref=$1 where media_ref=$2', [
      source,
      target,
    ]);
    await expect(registry.resolveRefs([source])).rejects.toThrow('Cyclic media redirect');
    await first.query('update media_works set redirect_media_ref=$1 where media_ref=$2', [
      randomUUID(),
      target,
    ]);
    await expect(registry.resolveRefs([source])).rejects.toThrow(
      'Media redirect target is unavailable',
    );
  });

  async function compete(holder: Client, contender: Client, operation: () => Promise<unknown>) {
    const {
      rows: [{ pid }],
    } = await contender.query<{ pid: number }>('select pg_backend_pid() as pid');
    let done = false;
    pending = operation().finally(() => {
      done = true;
    });
    void pending.catch(() => {});
    while (!done) {
      const { rows } = await holder.query<{ blocked: boolean }>(
        'select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked',
        [pid],
      );
      if (rows[0].blocked) return;
      await delay(5);
    }
    await pending;
    throw new Error('Concurrent operation did not wait for the transaction');
  }

  function pauseMerge(write: () => Promise<unknown>) {
    afterQuery(first, /(?:select .*|delete )from "history_items"/i, () =>
      compete(first, second, write),
    );
  }

  async function race(write: () => Promise<unknown>) {
    pauseMerge(write);
    await merge();
    expect(pending).toBeDefined();
    await pending;
  }

  it('keeps an opening concurrent with a merge', async () => {
    await race(() => history.upsert(userId, source));
    const rows = await history.findByUserId(userId);
    expect(rows.map((row) => row.mediaRef)).toEqual([target]);
    expect(rows[0].openedAt.getTime()).toBeGreaterThan(new Date('2025-01-01').getTime());
  });

  it('waits for an uncommitted upsert before moving history', async () => {
    afterQuery(second, /insert into "history_items"/i, () => compete(second, first, merge));
    await history.upsert(userId, source);
    expect(pending).toBeDefined();
    await pending;
    const rows = await history.findByUserId(userId);
    expect(rows.map((row) => row.mediaRef)).toEqual([target]);
    expect(rows[0].openedAt.getTime()).toBeGreaterThan(Date.parse('2025-01-01'));
  });

  it('redirects a previously absent key', async () => {
    await history.clear(userId);
    await race(() => history.upsert(userId, source));
    expect((await history.findByUserId(userId)).map((row) => row.mediaRef)).toEqual([target]);
  });

  it.each(['remove', 'clear'] as const)('does not resurrect history on %s', async (method) => {
    await race(() =>
      method === 'remove' ? history.remove(userId, source) : history.clear(userId),
    );
    expect(await history.findByUserId(userId)).toEqual([]);
  });

  function discussion() {
    const repo = new MediaCommentsRepository(service(second));
    const api = new MediaCommentsService(repo, new MediaCommentCursorService(new ConfigService()));
    return { repo, api };
  }

  it('moves a discussion with a concurrent reply, preserving moderation and notifications', async () => {
    const { repo, api } = discussion();
    const root = (await repo.create(source, userId, 'root'))!;
    const hidden = (await repo.create(source, userId, 'hidden', root.commentId))!;
    await drizzle(first)
      .update(mediaComments)
      .set({ publicationState: 'moderation_hidden' })
      .where(eq(mediaComments.commentId, hidden.commentId));
    const deleted = (await repo.create(source, userId, 'deleted', root.commentId))!;
    await repo.softDelete(deleted.commentId, userId);
    const existing = await api.create(peerId, target, { body: 'existing' });
    afterQuery(second, /insert into "media_comments"/i, () => compete(second, first, merge));
    const reply = await api.create(peerId, source, {
      body: 'reply',
      parentCommentId: root.commentId,
    });
    expect(pending).toBeDefined();
    await pending;
    await merge();
    await expect(api.list(source, { limit: 10 })).rejects.toMatchObject({ status: 404 });
    const page = await api.list(target, { limit: 10 });
    expect(page.items.map((c) => c.commentId).sort()).toEqual(
      [existing.commentId, root.commentId, reply.commentId].sort(),
    );
    expect(await repo.findById(root.commentId)).toEqual({ ...root, mediaRef: target });
    expect(await repo.findById(reply.commentId)).toMatchObject({
      mediaRef: target,
      parentCommentId: root.commentId,
    });
    expect(await repo.findById(hidden.commentId)).toMatchObject({
      mediaRef: target,
      publicationState: 'moderation_hidden',
    });
    const movedDeleted = await repo.findById(deleted.commentId);
    expect(movedDeleted?.mediaRef).toBe(target);
    expect(movedDeleted?.deletedAt).toBeInstanceOf(Date);
    expect(await api.replies(userId)).toMatchObject({
      count: 1,
      items: [{ commentId: reply.commentId, slug: (await registry.resolve(target))!.slug }],
    });
  });

  it('rejects a stale publication waiting behind a merge', async () => {
    const { api } = discussion();
    afterQuery(first, /update "media_works" set/i, () =>
      compete(first, second, () => api.create(peerId, source, { body: 'late' })),
    );
    await merge();
    await expect(pending).rejects.toMatchObject({ status: 404 });
    expect(
      await drizzle(first)
        .select()
        .from(mediaComments)
        .where(inArray(mediaComments.mediaRef, [source, target])),
    ).toEqual([]);
  });

  it('keeps the discussion on the original work on rollback', async () => {
    const { api } = discussion();
    const root = await api.create(peerId, source, { body: 'root' });
    afterQuery(first, /update "media_works" set/i, async () => {
      const moved = await new MediaCommentsRepository(service(first)).findById(root.commentId);
      expect(moved?.mediaRef).toBe(target);
      throw new Error('rollback probe');
    });
    await expect(merge()).rejects.toMatchObject({ cause: { message: 'rollback probe' } });
    expect((await api.list(source, { limit: 10 })).items).toMatchObject([
      { commentId: root.commentId },
    ]);
    expect((await api.list(target, { limit: 10 })).items).toEqual([]);
  });

  it('preserves Telegram mutes and the first position in shared watchlists', async () => {
    const db = drizzle(first);
    await db.insert(telegramBotAccounts).values([{ userId }, { userId: peerId }]);
    await db.insert(telegramBotMutes).values([
      { userId, mediaRef: source },
      { userId: peerId, mediaRef: source },
      { userId: peerId, mediaRef: target },
    ]);
    const other = 'work_' + randomUUID();
    await db.insert(friendships).values({
      requesterId: userId,
      recipientId: peerId,
      acceptedAt: new Date(),
      watchlist: [source, other, target],
    });
    const friends = new FriendsService(service(second), {
      notify: jest.fn(),
    } as unknown as FriendsSocket);
    await merge();
    const mutes = await db
      .select()
      .from(telegramBotMutes)
      .where(inArray(telegramBotMutes.userId, [userId, peerId]));

    expect(await friends.watchlist(userId, peerId)).toEqual([target, other]);
    expect(mutes.map((m) => m.mediaRef)).toEqual([target, target]);
    expect(await friends.watchlist(userId, peerId, { action: 'remove', mediaRef: source })).toEqual(
      [other],
    );
    expect(await friends.watchlist(userId, peerId, { action: 'add', mediaRef: source })).toEqual([
      target,
      other,
    ]);
  });

  it('rolls back the move and releases the waiting writer', async () => {
    afterQuery(first, /update "media_works" set/i, async () => {
      await compete(first, second, () => history.upsert(userId, source));
      throw new Error('rollback probe');
    });
    await expect(merge()).rejects.toMatchObject({
      cause: { message: 'rollback probe' },
    });
    expect(pending).toBeDefined();
    await pending;
    expect((await registry.resolve(source))?.mediaRef).toEqual(source);
    const rows = await history.findByUserId(userId);
    expect(rows.map((row) => row.mediaRef)).toEqual([source]);
    expect(rows[0].openedAt.getTime()).toBeGreaterThan(Date.parse('2025-01-01'));
  });

  it('rechecks aliases after overlapping merges through different namespaces', async () => {
    await registry.resolveOrCreate({
      type: 'series',
      ids: { imdb: 'tt' + id, tmdb: id },
      title: id,
    });
    const third = await registry.resolveOrCreate({
      type: 'movie',
      ids: { kinopoisk: id },
      title: id,
    });
    refs.push(third.mediaRef);
    const other = new MediaRegistryService(service(second));
    await race(() =>
      other.resolveOrMergeVerified({ type: 'movie', ids: { tmdb: id, kinopoisk: id }, title: id }),
    );
    await history.upsert(userId, source);
    for (const ref of [source, target, 'tmdb:' + id, 'anilist:' + id]) {
      expect((await registry.resolve(ref))?.mediaRef).toEqual(third.mediaRef);
    }
    expect((await history.findByUserId(userId)).map((row) => row.mediaRef)).toEqual([
      third.mediaRef,
    ]);
  });

  it('rechecks a stale per-user mapping after a global merge', async () => {
    await race(() =>
      canonicalizeUserMedia(
        drizzle(second),
        [{ sourceMediaRef: 'legacy', canonicalMediaRef: source }],
        userId,
      ),
    );
    expect(await pending).toEqual([{ sourceMediaRef: 'legacy', canonicalMediaRef: target }]);
    expect((await history.findByUserId(userId)).map((row) => row.mediaRef)).toEqual([target]);
  });

  it('serializes a user-scoped move with deletion on the destination', async () => {
    pauseMerge(() => history.remove(userId, target));
    await canonicalizeUserMedia(
      drizzle(first),
      [{ sourceMediaRef: source, canonicalMediaRef: target }],
      userId,
    );
    expect(pending).toBeDefined();
    await pending;
    expect(await history.findByUserId(userId)).toEqual([]);
  });

  it('preserves microseconds and prefers the target on equal rating timestamps', async () => {
    await first.query("insert into history_items values ($1,$2,'2025-01-01 00:00:00.000001Z')", [
      userId,
      target,
    ]);
    await first.query('insert into ratings (user_id,media_ref,value) values ($1,$2,5),($1,$3,8)', [
      userId,
      source,
      target,
    ]);
    await merge();
    const { rows } = await first.query(
      "select media_ref, opened_at = '2025-01-01 00:00:00.000001Z' as exact from history_items where user_id=$1",
      [userId],
    );
    expect(rows).toEqual([{ media_ref: target, exact: true }]);
    expect(await new RatingsRepository(service(second)).find(userId, target)).toMatchObject({
      value: 8,
    });
  });

  it('removes a favorite after transfer, then deduplicates a stale batch', async () => {
    const favorites = new FavoritesRepository(service(second));
    await favorites.addMediaRefs(userId, [source]);
    await race(() => favorites.removeMediaRef(userId, source));
    expect(await favorites.findMediaRefsByUserId(userId)).toEqual([]);
    await favorites.addMediaRefs(userId, [source, target]);
    expect(await favorites.findMediaRefsByUserId(userId)).toEqual([target]);
  });

  it('keeps progress written during the merge and removes it by the old key', async () => {
    const progress = new ContinueWatchingRepository(service(second));
    const item = { userId, mediaRef: source, sourceRef: 'stream', positionSeconds: 1 };
    await progress.upsertAndTrim(item);
    await race(() => progress.upsertAndTrim({ ...item, positionSeconds: 120 }));
    expect(await progress.findByUserId(userId)).toMatchObject([
      { mediaRef: target, positionSeconds: 120 },
    ]);
    await progress.remove(userId, source);
    expect(await progress.findByUserId(userId)).toEqual([]);
  });

  it('updates a rating on the target and removes it by the old key', async () => {
    const ratings = new RatingsRepository(service(second));
    await ratings.upsert(userId, source, 4);
    await race(() => ratings.upsert(userId, source, 9));
    expect(await ratings.find(userId, target)).toMatchObject({ value: 9 });
    expect(await ratings.find(userId, source)).toBeUndefined();
    await ratings.delete(userId, source);
    expect(await ratings.find(userId, target)).toBeUndefined();
  });

  it('retains the newer review within a millisecond and moves both IDs', async () => {
    const ids = [randomUUID(), randomUUID()]
      .sort()
      .reverse()
      .map((uuid) => 'review_' + uuid);
    await first.query(
      `
      insert into reviews (review_id,user_id,media_ref,title,body,updated_at) values
      ($4,$1,$2,'first','A valid review body for the merge test.','2026-01-01 00:00:00.000001Z'),
      ($5,$1,$3,'second','A valid review body for the merge test.','2026-01-01 00:00:00.000002Z')
      `,
      [userId, target, source, ...ids],
    );
    await merge();
    const result = await first.query(
      `
      select review_id, media_ref, deleted_at is null as active from reviews where user_id=$1 order by title
    `,
      [userId],
    );
    expect(result.rows).toEqual([
      { review_id: ids[0], media_ref: target, active: false },
      { review_id: ids[1], media_ref: target, active: true },
    ]);
  });

  it('creates a review on the target', async () => {
    const reviews = new ReviewsRepository(service(second));
    await race(() =>
      reviews.create({
        userId,
        mediaRef: source,
        title: 'test',
        body: 'A valid review body for the merge test.',
        isSpoiler: false,
      }),
    );
    expect(await reviews.findActiveByOwnerAndMedia(userId, target)).toBeDefined();
  });

  it('keeps the target delivery and applies concurrent inbox clear once', async () => {
    const item = {
      userId,
      event: 'movie-today' as const,
      eventKey: 'event',
      title: 'test',
      releaseDate: '2026-01-01',
    };
    const [kept] = await drizzle(first)
      .insert(releaseNotifications)
      .values([
        { ...item, mediaRef: target },
        { ...item, mediaRef: source },
        { ...item, mediaRef: source, eventKey: 'second' },
      ])
      .returning();
    const inbox = new ReleaseNotificationsService(service(second));
    await race(() => inbox.clear(userId));
    const rows = await drizzle(first)
      .select()
      .from(releaseNotifications)
      .where(eq(releaseNotifications.userId, userId));
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.eventKey === 'event')?.id).toBe(kept.id);
    expect(rows.every((row) => row.mediaRef === target && row.clearedAt)).toBe(true);
    expect(rows[0].clearBatch).toBe(rows[1].clearBatch);
  });
});
