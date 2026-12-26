import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { EventEmitter } from 'node:events';
import { DatabaseService } from '../database/database.service';
import { writeUserMedia } from '../user-media/user-media-write';
import { users } from '../users/entities/user.entity';
import { FriendsSocket } from './friends.socket';
import {
  friendships as f,
  sharedWatching,
  hiddenPresence,
  userBlocks as b,
} from './friendship.entity';

export const friendActions = [
  'request',
  'cancel',
  'accept',
  'decline',
  'remove',
  'block',
  'unblock',
] as const;

function between(first: string, second: string) {
  return and(eq(f.requesterId, first), eq(f.recipientId, second));
}

@Injectable()
export class FriendsService {
  readonly notices = new EventEmitter<{
    friend: [recipient: string, sender: string, kind: 'request' | 'accept'];
    room: [
      recipient: string,
      sender: string,
      kind: 'invite' | 'join',
      title: string,
      expiresAt: number,
    ];
  }>();
  readonly accessRevoked = new EventEmitter<{ pair: [string, string, 'block' | 'remove'] }>();

  constructor(
    private readonly database: DatabaseService,
    private readonly live: FriendsSocket,
  ) {}

  sendReaction(id: string, room: string, emoji: string) {
    this.live.notify(id, 'reaction:' + room + ':' + emoji);
  }

  refreshChat(id: string, room: string) {
    this.live.notify(id, 'chat:' + room);
  }

  refreshRooms(id: string) {
    this.live.notify(id, 'rooms');
  }

  async roomProfiles(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.database.db
      .select({
        userId: users.id,
        displayName: users.displayName,
        handle: users.handle,
        avatarAssetId: users.avatarAssetId,
      })
      .from(users)
      .where(inArray(users.id, ids));
    return rows.map(({ avatarAssetId, ...profile }) => ({
      ...profile,
      avatarUrl: avatarAssetId ? `/api/v1/profile-assets/avatar_${avatarAssetId}.webp` : null,
    }));
  }

  async shareWatching(id: string, visible: boolean) {
    if (visible) {
      const [created] = await this.database.db
        .insert(sharedWatching)
        .values({ userId: id })
        .onConflictDoNothing()
        .returning();
      if (created) this.live.clearWatching(id);
    } else {
      await this.database.db.delete(sharedWatching).where(eq(sharedWatching.userId, id));
      this.live.clearWatching(id);
    }
    this.live.notify(id);
    this.live.presenceChanged(id, true);
  }

  async visibility(id: string, visible: boolean) {
    if (visible) await this.database.db.delete(hiddenPresence).where(eq(hiddenPresence.userId, id));
    else await this.database.db.insert(hiddenPresence).values({ userId: id }).onConflictDoNothing();
    this.live.notify(id);
    this.live.presenceChanged(id, true);
  }

  private deliveries(id: string) {
    return or(
      and(eq(f.recipientId, id), isNull(f.acceptedAt)),
      and(eq(f.requesterId, id), isNotNull(f.acceptedAt)),
    );
  }

  async inbox(id: string) {
    const [hidden] = await this.database.db
      .select()
      .from(hiddenPresence)
      .where(eq(hiddenPresence.userId, id));
    const items = await this.database.db
      .select({
        id: f.notificationId,
        read: f.notificationRead,
        userId: users.id,
        handle: users.handle,
        displayName: users.displayName,
        acceptedAt: f.acceptedAt,
        requestedAt: f.requestedAt,
      })
      .from(f)
      .innerJoin(
        users,
        eq(
          users.id,
          sql`case when ${f.acceptedAt} is null then ${f.requesterId} else ${f.recipientId} end`,
        ),
      )
      .where(and(this.deliveries(id), or(isNull(f.acceptedAt), eq(f.notificationRead, false))))
      .orderBy(sql`coalesce(${f.acceptedAt}, ${f.requestedAt}) desc`);
    const [sharing] = await this.database.db
      .select()
      .from(sharedWatching)
      .where(eq(sharedWatching.userId, id));
    return { visible: !hidden, shareWatching: !!sharing, items };
  }

  async read(id: string, ids: string[]) {
    await this.database.db
      .update(f)
      .set({ notificationRead: true })
      .where(and(this.deliveries(id), inArray(f.notificationId, ids)));
    this.live.notify(id);
  }

  async list(id: string) {
    return { relationships: await this.relationships(id) };
  }

  private relationships(id: string) {
    return this.database.db
      .select({
        userId:
          sql<string>`case when ${f.requesterId} = ${id} then ${f.recipientId} else ${f.requesterId} end`.as(
            'peer_id',
          ),
        status: sql<string>`case when ${f.acceptedAt} is not null then 'friends'
        when ${f.requesterId} = ${id} then 'outgoing' else 'incoming' end`.as('status'),
      })
      .from(f)
      .where(or(eq(f.requesterId, id), eq(f.recipientId, id)))
      .unionAll(
        this.database.db
          .select({
            userId: sql<string>`${b.blockedId}`,
            status: sql<string>`'blocked'`,
          })
          .from(b)
          .where(eq(b.blockerId, id)),
      );
  }

  async directory(id: string, handles?: string[]) {
    const links = this.relationships(id).as('links');
    const rows = await this.database.db
      .select({
        userId: users.id,
        hidden: hiddenPresence.userId,
        sharing: sharedWatching.userId,
        handle: users.handle,
        displayName: users.displayName,
        avatarAssetId: users.avatarAssetId,
        isAdmin: sql<boolean>`${users.role} = 'admin'`,
        status: sql<string>`coalesce(${links.status}, case when ${b.blockerId} is null then 'none' else 'unavailable' end)`,
      })
      .from(users)
      .leftJoin(sharedWatching, eq(sharedWatching.userId, users.id))
      .leftJoin(hiddenPresence, eq(hiddenPresence.userId, users.id))
      .leftJoin(links, eq(links.userId, users.id))
      .leftJoin(b, and(eq(b.blockerId, users.id), eq(b.blockedId, id)))
      .where(
        handles ? and(ne(users.id, id), inArray(users.handle, handles)) : isNotNull(links.userId),
      )
      .orderBy(users.displayName, users.handle);
    return rows.map(({ avatarAssetId, hidden, sharing, ...person }) => ({
      ...(person.status === 'friends' && sharing
        ? {
            watching: this.live.watching(person.userId)?.title,
            watchId: this.live.watching(person.userId)?.watchId,
          }
        : {}),
      ...(person.status === 'friends' && !hidden
        ? { online: this.live.online(person.userId) }
        : {}),
      ...person,
      avatarUrl: avatarAssetId ? `/api/v1/profile-assets/avatar_${avatarAssetId}.webp` : null,
    }));
  }

  async sharesWatching(id: string) {
    const [row] = await this.database.db
      .select()
      .from(sharedWatching)
      .where(eq(sharedWatching.userId, id));
    return !!row;
  }

  async watchlist(
    id: string,
    target: string,
    change?: { mediaRef: string; action: 'add' | 'remove' },
  ) {
    const pair = and(or(between(id, target), between(target, id)), isNotNull(f.acceptedAt));
    const fields = { watchlist: f.watchlist };
    if (!change) {
      const [row] = await this.database.db.select(fields).from(f).where(pair);
      if (!row) throw new NotFoundException();
      return row.watchlist;
    }

    // PostgreSQL rechecks the current row after concurrent updates to the pair.
    const [row] = await writeUserMedia(this.database.db, [change.mediaRef], (tx, [ref]) =>
      tx
        .update(f)
        .set({
          watchlist:
            change.action === 'remove'
              ? sql`array_remove(${f.watchlist}, ${ref}::text)`
              : sql`case when ${ref} = any(${f.watchlist}) then ${f.watchlist}
            else array_prepend(${ref}::text, ${f.watchlist}) end`,
        })
        .where(pair)
        .returning(fields),
    );
    if (!row) throw new NotFoundException();
    this.live.notify(id);
    this.live.notify(target);
    return row.watchlist;
  }

  async canInvite(id: string, target: string): Promise<boolean> {
    const [friend] = await this.database.db
      .select({ id: f.requesterId })
      .from(f)
      .where(and(or(between(id, target), between(target, id)), isNotNull(f.acceptedAt)));
    return !!friend;
  }

  async hasBlockWith(id: string, members: string[]) {
    const [block] = await this.database.db
      .select({ id: b.blockerId })
      .from(b)
      .where(
        or(
          and(eq(b.blockerId, id), inArray(b.blockedId, members)),
          and(eq(b.blockedId, id), inArray(b.blockerId, members)),
        ),
      )
      .limit(1);
    return !!block;
  }

  async change(
    id: string,
    target: string,
    action: (typeof friendActions)[number],
    notificationId?: string,
  ) {
    if (id === target) throw new BadRequestException('Выберите другого пользователя');
    const outgoing = between(id, target);
    const incoming = between(target, id);
    const pair = or(outgoing, incoming);
    const ownBlock = and(eq(b.blockerId, id), eq(b.blockedId, target));

    await this.database.db.transaction(async (tx) => {
      // Serialize both directions even when the pair has no rows yet.
      const key = [id, target].sort().join(':');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const accounts = await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, [id, target]))
        .for('key share');
      if (accounts.length !== 2) throw new NotFoundException('Пользователь не найден');

      if (action === 'block') {
        await tx.delete(f).where(pair);
        await tx.insert(b).values({ blockerId: id, blockedId: target }).onConflictDoNothing();
        return;
      }
      if (action === 'unblock') {
        await tx.delete(b).where(ownBlock);
        return;
      }
      if (action === 'request') {
        const [block] = await tx
          .select()
          .from(b)
          .where(or(ownBlock, and(eq(b.blockerId, target), eq(b.blockedId, id))));
        if (block) throw new ConflictException('Заявка недоступна');
        const result = await tx
          .insert(f)
          .values({ requesterId: id, recipientId: target })
          .onConflictDoNothing();
        if (!result.rowCount) throw new ConflictException('Заявка или дружба уже существует');
        return;
      }
      const pending = and(
        action === 'cancel' ? outgoing : incoming,
        isNull(f.acceptedAt),
        notificationId ? eq(f.notificationId, notificationId) : undefined,
      );
      const result =
        action === 'accept'
          ? await tx
              .update(f)
              .set({
                acceptedAt: sql`now()`,
                notificationId: sql`gen_random_uuid()`,
                notificationRead: false,
              })
              .where(pending)
          : await tx
              .delete(f)
              .where(action === 'remove' ? and(pair, isNotNull(f.acceptedAt)) : pending);
      if (!result.rowCount) throw new NotFoundException('Заявка или дружба не найдена');
    });
    if (action === 'request' || action === 'accept')
      this.notices.emit('friend', target, id, action);
    if (action === 'block' || action === 'remove')
      this.accessRevoked.emit('pair', id, target, action);
    this.live.notify(id);
    this.live.notify(target);
  }
}
