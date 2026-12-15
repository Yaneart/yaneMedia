import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FriendsService } from '../friends/friends.service';
import type { CreateRoomDto, PlaybackDto } from './rooms.dto';

const ownerTimeout = 60_000;
const inviteLifetime = 10 * 60_000;
type Room = CreateRoomDto & {
  id: string;
  ownerId: string;
  expiresAt: number;
  members: Set<string>;
  invitations: Map<string, { invitationId: string; expiresAt: number }>;
  accessVersion: number;
  playback: { playing: boolean; positionSeconds: number; updatedAt: number };
};

@Injectable()
export class RoomsService implements OnModuleInit, OnModuleDestroy {
  private readonly rooms = new Map<string, Room>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly friends: FriendsService) {}

  onModuleInit() {
    this.friends.accessRevoked.on('pair', this.revoke);
    this.timer = setInterval(() => {
      for (const room of this.rooms.values()) {
        if (room.expiresAt <= Date.now()) {
          this.rooms.delete(room.id);
          continue;
        }
        for (const [id, invite] of room.invitations)
          if (invite.expiresAt <= Date.now()) room.invitations.delete(id);
      }
    }, ownerTimeout);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.friends.accessRevoked.off('pair', this.revoke);
    this.rooms.clear();
  }

  private revoke = (actor: string, target: string, action: 'block' | 'remove') => {
    for (const room of this.rooms.values()) {
      const actorPresent = room.members.has(actor);
      const targetPresent = room.members.has(target);
      if (!actorPresent && !targetPresent) continue;
      if (action === 'remove' && room.ownerId !== actor && room.ownerId !== target) continue;
      room.accessVersion++;
      if (actorPresent) room.invitations.delete(target);
      if (targetPresent) room.invitations.delete(actor);
      if (actorPresent && targetPresent)
        room.members.delete(room.ownerId === target ? actor : target);
    }
  };

  private active(id: string) {
    const room = this.rooms.get(id);
    if (!room || room.expiresAt <= Date.now()) {
      this.rooms.delete(id);
      throw new NotFoundException();
    }
    return room;
  }

  private member(id: string, user: string, ownerOnly = false) {
    const room = this.active(id);
    if (!room.members.has(user)) throw new NotFoundException();
    if (ownerOnly && room.ownerId !== user) throw new ForbiddenException();
    return room;
  }

  private snapshot(room: Room) {
    const { id, ownerId, mediaRef, episode, control, playback, members, expiresAt } = room;
    return { id, ownerId, mediaRef, episode, control, playback, members: [...members], expiresAt };
  }

  create(ownerId: string, body: CreateRoomDto) {
    for (const room of this.rooms.values())
      if (room.ownerId === ownerId && room.expiresAt > Date.now())
        throw new ConflictException('У вас уже есть активная комната');
    const room: Room = {
      ...body,
      id: randomUUID(),
      ownerId,
      expiresAt: Date.now() + ownerTimeout,
      members: new Set([ownerId]),
      invitations: new Map(),
      accessVersion: 0,
      playback: { playing: false, positionSeconds: 0, updatedAt: Date.now() },
    };
    this.rooms.set(room.id, room);
    return this.snapshot(room);
  }

  state(id: string, user: string) {
    return this.snapshot(this.member(id, user));
  }

  // The owner's player renews the room even when playback is paused.
  reconnect(id: string, user: string) {
    const room = this.member(id, user);
    if (user === room.ownerId) room.expiresAt = Date.now() + ownerTimeout;
    return this.snapshot(room);
  }

  private async checkAccess(room: Room, user: string) {
    // Membership or blocks can change while PostgreSQL is checking access.
    const version = room.accessVersion;
    if (
      !(await this.friends.canInvite(room.ownerId, user)) ||
      (await this.friends.hasBlockWith(user, [...room.members]))
    )
      throw new ForbiddenException();
    this.active(room.id);
    if (room.accessVersion !== version) throw new ConflictException();
  }

  async invite(id: string, owner: string, user: string) {
    const room = this.member(id, owner, true);
    if (room.members.has(user)) throw new ConflictException();
    await this.checkAccess(room, user);
    const pending = room.invitations.get(user);
    if (pending && pending.expiresAt > Date.now()) return pending;
    const invite = { invitationId: randomUUID(), expiresAt: Date.now() + inviteLifetime };
    room.invitations.set(user, invite);
    return invite;
  }

  async join(id: string, user: string, invitationId: string) {
    const room = this.active(id);
    const invite = room.invitations.get(user);
    if (!invite || invite.invitationId !== invitationId || invite.expiresAt <= Date.now())
      throw new NotFoundException();
    await this.checkAccess(room, user);
    if (invite.expiresAt <= Date.now()) throw new NotFoundException();
    room.invitations.delete(user);
    room.members.add(user);
    room.accessVersion++;
    return this.snapshot(room);
  }

  control(id: string, user: string, control: Room['control']) {
    const room = this.member(id, user, true);
    room.control = control;
    return this.snapshot(room);
  }

  playback(id: string, user: string, { action, positionSeconds }: PlaybackDto) {
    const room = this.member(id, user);
    if (room.control === 'owner' && room.ownerId !== user) throw new ForbiddenException();
    room.playback = {
      playing: action === 'seek' ? room.playback.playing : action === 'play',
      positionSeconds,
      updatedAt: Date.now(),
    };
    return this.snapshot(room);
  }

  leave(id: string, user: string) {
    const room = this.member(id, user);
    if (user === room.ownerId) this.rooms.delete(id);
    else {
      room.members.delete(user);
      room.accessVersion++;
    }
  }

  end(id: string, user: string) {
    this.member(id, user, true);
    this.rooms.delete(id);
  }
}
