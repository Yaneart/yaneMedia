import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { FriendsSocket } from '../friends/friends.socket';
import { ConfigService } from '@nestjs/config';
import { loadTurn } from './turn';
import { Voice } from './voice';
import { FriendsService } from '../friends/friends.service';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateRoomDto, type PlaybackDto, type StatusDto, type WaitingDto } from './rooms.dto';

const ownerTimeout = 180_000;
const inviteLifetime = 10 * 60_000;
type WatchRequest = {
  id: string;
  sender: string;
  target: string;
  owner: string;
  watchId: string;
  roomId?: string;
  generation?: number;
  title: string;
  expiresAt: number;
};
type Ticket = { invitationId: string; expiresAt: number };
type Viewer = {
  status: StatusDto['status'] | 'offline';
  seen: number;
  since: number;
  skipped?: boolean;
};
function viewer(now = Date.now()): Viewer {
  return { status: 'selecting', seen: now, since: now };
}
function ready(v: Viewer) {
  return v.status === 'ready' || v.status === 'watching';
}
type Message = { id: string; userId: string; text: string; sentAt: number };
type Room = CreateRoomDto & {
  inbox: Map<string, Message[]>;
  recent: Map<string, number[]>;
  id: string;
  code: string;
  ownerId: string;
  expiresAt: number;
  members: Set<string>;
  viewers: Map<string, Viewer>;
  generation: number;
  wait: boolean;
  heldAt?: number;
  waitingFor: string[];
  invitations: Map<string, Ticket>;
  link?: Ticket;
  outcomes: Map<string, 'declined' | 'expired' | 'unavailable'>;
  accessVersion: number;
  playback: {
    version: number;
    timeline?: Pick<PlaybackDto, 'provider' | 'edition' | 'durationSeconds'>;
    playing: boolean;
    positionSeconds: number;
    updatedAt: number;
  };
};

@Injectable()
export class RoomsService implements OnModuleInit, OnModuleDestroy {
  private readonly codes = new Set<string>();
  private readonly rooms = new Map<string, Room>();
  private readonly requests = new Map<string, WatchRequest>();
  private timer?: NodeJS.Timeout;

  private readonly voice: Voice;
  constructor(
    private readonly friends: FriendsService,
    private readonly socket: FriendsSocket,
    config: ConfigService = new ConfigService(),
  ) {
    this.voice = new Voice(
      (id, user) => this.currentRoom(id)?.members.has(user) ?? false,
      loadTurn(config.get<string>('TURN_HOST'), config.get<string>('TURN_CONFIG_FILE')),
    );
  }

  onModuleInit() {
    this.socket.voice.on('message', this.voice.message).on('disconnect', this.voice.disconnect);
    this.friends.accessRevoked.on('pair', this.revoke);
    this.timer = setInterval(() => this.cleanup(), 2000);
  }

  onModuleDestroy() {
    this.socket.voice.off('message', this.voice.message).off('disconnect', this.voice.disconnect);
    clearInterval(this.timer);
    this.friends.accessRevoked.off('pair', this.revoke);
    this.requests.clear();
    for (const id of this.rooms.keys()) this.voice.remove(id);
    this.rooms.clear();
    this.codes.clear();
  }

  private notify(room: Room) {
    for (const id of room.members) this.friends.refreshRooms(id);
  }

  private close(room: Room) {
    this.voice.remove(room.id);
    this.rooms.delete(room.id);
    this.codes.delete(room.code);
    this.notify(room);
    for (const id of room.invitations.keys()) this.friends.refreshRooms(id);
  }

  private finishInvite(room: Room, id: string, outcome: 'declined' | 'expired' | 'unavailable') {
    if (!room.invitations.delete(id)) return;
    room.outcomes.set(id, outcome);
    this.friends.refreshRooms(id);
    this.friends.refreshRooms(room.ownerId);
  }

  private current(req: WatchRequest) {
    const watch = this.socket.watching(req.target);
    if (req.expiresAt <= Date.now() || watch?.watchId !== req.watchId) return false;
    if (!req.roomId) return true;
    const room = this.rooms.get(req.roomId);
    return (
      !!room &&
      room.expiresAt > Date.now() &&
      room.generation === req.generation &&
      room.members.has(req.target) &&
      !room.members.has(req.sender) &&
      !room.invitations.has(req.sender)
    );
  }

  private finishRequest(req: WatchRequest) {
    this.requests.delete(req.id);
    this.friends.refreshRooms(req.owner);
    this.friends.refreshRooms(req.sender);
  }

  private async checkRequest(req: WatchRequest) {
    if (
      !(await this.friends.sharesWatching(req.target)) ||
      !(await this.friends.canInvite(req.target, req.sender))
    )
      throw new ForbiddenException();
    if (req.roomId) await this.checkAccess(this.member(req.roomId, req.target), req.sender);
    if (!this.current(req)) throw new ConflictException();
  }

  async requestWatch(sender: string, target: string, watchId: string) {
    this.cleanup();
    const watch = this.socket.watching(target);
    if (!watch || watch.watchId !== watchId) throw new NotFoundException();
    const room = watch.roomId ? this.member(watch.roomId, target) : undefined;
    const req = {
      id: randomUUID(),
      sender,
      target,
      watchId,
      owner: room?.ownerId ?? target,
      roomId: room?.id,
      generation: room?.generation,
      title: room?.title ?? watch.title,
      expiresAt: Date.now() + 120000,
    };
    await this.checkRequest(req);
    for (const other of this.requests.values())
      if (other.sender === sender && other.owner === req.owner) throw new ConflictException();
    this.requests.set(req.id, req);
    this.friends.notices.emit('room', req.owner, sender, 'join', req.title, req.expiresAt);
    this.friends.refreshRooms(req.owner);
    this.friends.refreshRooms(sender);
  }

  private pending(owner: string, id: string) {
    const req = this.requests.get(id);
    if (!req || req.owner !== owner || !this.current(req)) throw new NotFoundException();
    return req;
  }

  reject(owner: string, id: string) {
    this.finishRequest(this.pending(owner, id));
  }

  async approve(owner: string, id: string) {
    const req = this.pending(owner, id);
    await this.checkRequest(req);
    this.pending(owner, id);
    let room: Room;
    if (req.roomId) room = this.member(req.roomId, owner, true);
    else {
      const raw = this.socket.watching(owner)?.content;
      if (!raw) throw new ConflictException();
      let data: Partial<CreateRoomDto>;
      try {
        data = JSON.parse(raw) as Partial<CreateRoomDto>;
      } catch {
        throw new ConflictException();
      }
      if (!data || typeof data !== 'object') throw new ConflictException();
      const { mediaRef, title, episode, binding } = data;
      const body = plainToInstance(CreateRoomDto, {
        mediaRef,
        title,
        episode,
        binding,
        control: 'owner',
      });
      if (validateSync(body, { whitelist: true }).length) throw new ConflictException();
      room = this.member(this.create(owner, body).id, owner);
    }
    this.issueInvite(room, req.sender);
    this.finishRequest(req);
  }

  private cleanup() {
    for (const req of this.requests.values()) if (!this.current(req)) this.finishRequest(req);
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (room.expiresAt <= now) {
        this.close(room);
        continue;
      }
      if (this.evaluate(room)) this.notify(room);
      for (const [id, invite] of room.invitations)
        if (invite.expiresAt <= now) this.finishInvite(room, id, 'expired');
      if (room.link && room.link.expiresAt <= now) {
        delete room.link;
        this.friends.refreshRooms(room.ownerId);
      }
    }
  }

  async list(user: string) {
    this.cleanup();
    const ids = new Set<string>();
    for (const req of this.requests.values()) if (req.owner === user) ids.add(req.sender);
    for (const room of this.rooms.values()) {
      if (room.members.has(user)) for (const id of room.members) ids.add(id);
      if (room.invitations.has(user)) ids.add(room.ownerId);
    }
    const profiles = await this.friends.roomProfiles([...ids]);
    const byId = new Map(profiles.map((p) => [p.userId, p]));
    type Content = Pick<Room, 'id' | 'code' | 'mediaRef' | 'episode'> & { title: string };
    const rooms: (Content & {
      control: Room['control'];
      playback: Room['playback'];
      serverTime: number;
      owner: boolean;
      members: typeof profiles;
      generation: number;
      wait: boolean;
      waitingFor: string[];
      statuses: Record<string, Viewer['status']>;
      sent?: string[];
      outcomes?: Record<string, string>;
      linkExpiresAt?: number;
    })[] = [];
    const invitations: (Content & Ticket & { sender: (typeof profiles)[number] })[] = [];
    for (const room of this.rooms.values()) {
      if (room.expiresAt <= Date.now()) continue;
      const { id, title, mediaRef, episode, control, ownerId } = room;
      const content = {
        id,
        code: room.code,
        title: title ?? mediaRef,
        mediaRef,
        episode,
        binding: room.binding,
      };
      const sender = byId.get(ownerId);
      const ticket = room.invitations.get(user);
      if (ticket && sender && ticket.expiresAt > Date.now())
        invitations.push({ ...content, ...ticket, sender });
      if (!room.members.has(user)) continue;
      const owner = ownerId === user;
      rooms.push({
        ...content,
        generation: room.generation,
        wait: room.wait,
        waitingFor: room.waitingFor,
        statuses: Object.fromEntries(Array.from(room.viewers, ([uid, v]) => [uid, v.status])),
        control,
        owner,
        playback: room.playback,
        serverTime: Date.now(),
        members: profiles.filter((p) => room.members.has(p.userId)),
        ...(owner && {
          sent: [...room.invitations.keys()],
          outcomes: Object.fromEntries(room.outcomes),
          linkExpiresAt: room.link?.expiresAt,
        }),
      });
    }
    const requests: (Pick<WatchRequest, 'id' | 'title' | 'expiresAt'> & {
      existing: boolean;
      sender: (typeof profiles)[number];
    })[] = [];
    const requested: string[] = [];
    for (const req of this.requests.values()) {
      if (req.sender === user) requested.push(req.watchId);
      const sender = byId.get(req.sender);
      if (req.owner === user && sender)
        requests.push({
          id: req.id,
          title: req.title,
          existing: !!req.roomId,
          sender,
          expiresAt: req.expiresAt,
        });
    }
    return {
      rooms,
      invitations,
      ...(requests.length && { requests }),
      ...(requested.length && { requested }),
    };
  }

  private revoke = (actor: string, target: string, action: 'block' | 'remove') => {
    for (const req of this.requests.values()) {
      const pair = [req.owner, req.target, req.sender];
      if (pair.includes(actor) && pair.includes(target)) this.finishRequest(req);
    }
    for (const room of this.rooms.values()) {
      const actorPresent = room.members.has(actor);
      const targetPresent = room.members.has(target);
      if (!actorPresent && !targetPresent) continue;
      if (action === 'remove' && room.ownerId !== actor && room.ownerId !== target) continue;
      room.accessVersion++;
      if (actorPresent) this.finishInvite(room, target, 'unavailable');
      if (targetPresent) this.finishInvite(room, actor, 'unavailable');
      this.notify(room);
      if (actorPresent && targetPresent)
        this.removeViewer(room, room.ownerId === target ? actor : target);
    }
  };

  private removeViewer(room: Room, user: string) {
    this.voice.remove(room.id, user);
    room.members.delete(user);
    room.inbox.delete(user);
    room.viewers.delete(user);
    if (this.evaluate(room)) this.notify(room);
  }
  chat(id: string, user: string) {
    const messages = this.member(id, user).inbox.get(user) ?? [];
    return messages.map((message) => ({ ...message, mine: message.userId === user }));
  }

  react(id: string, user: string, emoji: string) {
    const room = this.member(id, user);
    const retry = this.limit(room, 'reaction:' + user, Date.now(), 10, 5000);
    if (retry) return retry;
    for (const uid of room.members) this.friends.sendReaction(uid, id, emoji);
  }

  private limit(room: Room, key: string, now: number, count: number, windowMs: number) {
    const recent = (room.recent.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= count) return Math.ceil((recent[0] + windowMs - now) / 1000);
    room.recent.set(key, [...recent, now]);
  }

  send(id: string, user: string, text: string) {
    const room = this.member(id, user);
    const sentAt = Date.now();
    const retry = this.limit(room, 'chat:' + user, sentAt, 5, 10000);
    if (retry) return retry;
    const message = { id: randomUUID(), userId: user, text: text.trim(), sentAt };
    for (const uid of room.members) {
      const inbox = room.inbox.get(uid) ?? [];
      room.inbox.set(uid, [...inbox.slice(-49), message]);
      this.friends.refreshChat(uid, id);
    }
  }

  status(id: string, user: string, body: StatusDto) {
    const room = this.member(id, user);
    if (body.generation !== room.generation) throw new ConflictException();
    const v = room.viewers.get(user)!;
    const changed = v.status !== body.status;
    v.seen = Date.now();
    if (changed) {
      const wasReady = ready(v);
      v.status = body.status;
      if (ready(v) !== wasReady) v.since = v.seen;
    }
    if (this.evaluate(room) || changed) this.notify(room);
  }
  waiting(id: string, user: string, { action, version }: WaitingDto) {
    const room = this.member(id, user);
    if (user !== room.ownerId && (action !== 'pause' || room.control !== 'all'))
      throw new ForbiddenException();
    if (version !== room.playback.version) throw new ConflictException();
    if (action === 'skip' || action === 'pause') {
      if (room.heldAt === undefined) throw new ConflictException();
      if (action === 'pause') {
        delete room.heldAt;
        room.waitingFor = [];
        room.playback.version++;
      } else for (const uid of room.waitingFor) room.viewers.get(uid)!.skipped = true;
    } else room.wait = action === 'wait';
    this.evaluate(room);
    this.notify(room);
  }
  // Only a technical pause carries intent to resume.
  private evaluate(room: Room, start = false) {
    const now = Date.now(),
      clock = room.playback;
    let changed = false;
    const blockers: string[] = [];
    const held = room.heldAt !== undefined;
    for (const [uid, v] of room.viewers) {
      if (now - v.seen >= 10000 && v.status !== 'offline') {
        if (ready(v)) v.since = now;
        v.status = 'offline';
        changed = true;
      }
      if (ready(v) && now - v.since >= 2000) v.skipped = false;
      if (!room.wait || v.skipped || (!held && !clock.playing)) continue;
      if (ready(v)) {
        if (!room.waitingFor.includes(uid) || now - v.since >= 2000) continue;
      } else if (!start && !held && now - v.since < 4000) continue;
      if (room.heldAt !== undefined && now - room.heldAt >= 30000) v.skipped = true;
      else blockers.push(uid);
    }
    if (blockers.join() !== room.waitingFor.join()) {
      room.waitingFor = blockers;
      changed = true;
    }
    if (held === !!blockers.length) return changed;
    if (held) delete room.heldAt;
    else {
      room.heldAt = now;
      clock.positionSeconds = Math.min(
        clock.timeline?.durationSeconds ?? Infinity,
        clock.positionSeconds + Math.max(0, now - clock.updatedAt) / 1000,
      );
    }
    clock.playing = held;
    clock.updatedAt = now;
    clock.version++;
    return true;
  }

  private currentRoom(id: string) {
    const room = this.rooms.get(id);
    if (room && room.expiresAt <= Date.now()) {
      this.close(room);
      return;
    }
    return room;
  }

  private active(id: string) {
    const room = this.currentRoom(id);
    if (!room) throw new NotFoundException();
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
    return {
      id,
      code: room.code,
      ownerId,
      title: room.title,
      binding: room.binding,
      mediaRef,
      episode,
      control,
      playback,
      serverTime: Date.now(),
      members: [...members],
      expiresAt,
    };
  }

  private switchRoom(user: string, replaceRoomId?: string) {
    for (const room of this.rooms.values()) {
      if (!room.members.has(user) || room.expiresAt <= Date.now()) continue;
      if (room.id !== replaceRoomId) throw new ConflictException('Вы уже в другой комнате');
      this.leave(room.id, user);
      return;
    }
  }

  create(ownerId: string, { replaceRoomId, ...body }: CreateRoomDto) {
    this.switchRoom(ownerId, replaceRoomId);
    let code: string;
    do {
      code = randomBytes(6).toString('base64url');
    } while (this.codes.has(code));
    const room: Room = {
      ...body,
      code,
      id: randomUUID(),
      ownerId,
      expiresAt: Date.now() + ownerTimeout,
      members: new Set([ownerId]),
      inbox: new Map(),
      recent: new Map(),
      viewers: new Map([[ownerId, viewer()]]),
      generation: 0,
      wait: false,
      waitingFor: [],
      invitations: new Map(),
      outcomes: new Map(),
      accessVersion: 0,
      playback: { version: 0, playing: false, positionSeconds: 0, updatedAt: Date.now() },
    };
    this.codes.add(code);
    this.rooms.set(room.id, room);
    this.notify(room);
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

  private async requireFriendWithoutBlocks(room: Room, user: string) {
    if (
      !(await this.friends.canInvite(room.ownerId, user)) ||
      (await this.friends.hasBlockWith(user, [...room.members]))
    )
      throw new ForbiddenException();
  }

  private async checkAccess(room: Room, user: string) {
    const version = room.accessVersion;
    await this.requireFriendWithoutBlocks(room, user);
    this.active(room.id);
    if (room.accessVersion !== version) throw new ConflictException();
  }

  async invite(id: string, owner: string, user: string) {
    const room = this.member(id, owner, true);
    if (room.members.has(user)) throw new ConflictException();
    await this.checkAccess(room, user);
    return this.issueInvite(room, user);
  }

  private issueInvite(room: Room, user: string) {
    const owner = room.ownerId;
    const pending = room.invitations.get(user);
    if (pending && pending.expiresAt > Date.now()) return pending;
    const invite = { invitationId: randomUUID(), expiresAt: Date.now() + inviteLifetime };
    room.invitations.set(user, invite);
    this.friends.notices.emit(
      'room',
      user,
      owner,
      'invite',
      room.title ?? room.mediaRef,
      invite.expiresAt,
    );
    room.outcomes.delete(user);
    this.friends.refreshRooms(owner);
    this.friends.refreshRooms(user);
    return invite;
  }

  link(id: string, owner: string) {
    const room = this.member(id, owner, true);
    if (!room.link || room.link.expiresAt <= Date.now()) {
      room.link = { invitationId: randomUUID(), expiresAt: Date.now() + inviteLifetime };
      this.friends.refreshRooms(owner);
    }
    return room.link;
  }

  revokeLink(id: string, owner: string) {
    const room = this.member(id, owner, true);
    delete room.link;
    this.friends.refreshRooms(owner);
  }

  decline(id: string, user: string, invitationId: string) {
    const room = this.active(id);
    const ticket = room.invitations.get(user);
    if (!ticket || ticket.invitationId !== invitationId || ticket.expiresAt <= Date.now())
      throw new NotFoundException();
    this.finishInvite(room, user, 'declined');
  }

  async join(id: string, user: string, invitationId: string, replaceRoomId?: string) {
    const room = this.active(id);
    const ticket = () =>
      room.link?.invitationId === invitationId ? room.link : room.invitations.get(user);
    const invite = ticket();
    if (!invite || invite.invitationId !== invitationId || invite.expiresAt <= Date.now())
      throw new NotFoundException();
    // Another guest may join the same link while PostgreSQL checks blocks.
    // Recheck once against the new membership before admitting this viewer.
    let version = room.accessVersion;
    await this.requireFriendWithoutBlocks(room, user);
    if (version !== room.accessVersion) {
      version = room.accessVersion;
      await this.requireFriendWithoutBlocks(room, user);
    }
    this.active(id);
    if (version !== room.accessVersion) throw new ConflictException();
    if (ticket() !== invite || invite.expiresAt <= Date.now()) throw new NotFoundException();
    if (room.members.has(user)) return this.snapshot(room);
    this.switchRoom(user, replaceRoomId);
    room.invitations.delete(user);
    room.outcomes.delete(user);
    room.members.add(user);
    room.viewers.set(user, viewer());
    this.notify(room);
    room.accessVersion++;
    return this.snapshot(room);
  }

  control(id: string, user: string, control: Room['control']) {
    const room = this.member(id, user, true);
    room.control = control;
    this.notify(room);
    return this.snapshot(room);
  }

  playback(id: string, user: string, body: PlaybackDto) {
    const room = this.member(id, user);
    if (room.control === 'owner' && room.ownerId !== user) throw new ForbiddenException();
    const { action, version, episode, provider, edition, durationSeconds, positionSeconds } = body;
    const current = room.playback;
    if (version !== current.version) throw new ConflictException();
    if (action !== 'episode') {
      const boundProvider = room.binding?.startsWith('torrent:')
        ? 'torrent'
        : 'aniliberty-streaming';
      if (
        room.binding
          ? provider !== boundProvider || edition !== room.binding
          : provider === 'torrent' || provider === 'aniliberty-streaming'
      )
        throw new ConflictException();
      if (room.binding && !current.timeline && user !== room.ownerId) throw new ConflictException();
    }
    const stamp = { version: version + 1, updatedAt: Date.now() };
    if (action === 'episode') {
      if (!room.episode || !episode || episode.episodeNumber < 1) throw new ConflictException();
      if (room.binding || body.binding) {
        const currentFile = room.binding?.split(':');
        const next = body.binding?.split(':');
        if (
          !currentFile ||
          !next ||
          currentFile[0] !== next[0] ||
          currentFile[1] !== next[1] ||
          currentFile[2] === next[2]
        )
          throw new ConflictException();
        room.binding = body.binding;
      }
      room.episode = episode;
      room.generation++;
      if (room.heldAt !== undefined) room.heldAt = stamp.updatedAt;
      for (const uid of room.members) room.viewers.set(uid, viewer());
      room.playback = { ...stamp, playing: current.playing, positionSeconds: 0 };
    } else if (action === 'timeline') {
      // An episode's duration becomes known after loading the local stream.
      // Keep the clock anchored to the episode command, including any ad time.
      if (current.timeline || version === 0 || user !== room.ownerId) throw new ConflictException();
      room.playback = {
        ...current,
        version: version + 1,
        timeline: { provider, edition, durationSeconds },
      };
    } else {
      const timeline = current.timeline;
      if (
        positionSeconds > durationSeconds ||
        (timeline &&
          (timeline.provider !== provider ||
            timeline.edition !== edition ||
            Math.abs(timeline.durationSeconds - durationSeconds) > 1))
      )
        throw new ConflictException();
      room.playback = {
        ...stamp,
        timeline: timeline ?? { provider, edition, durationSeconds },
        playing: action === 'seek' ? current.playing : action === 'play',
        positionSeconds,
      };
    }
    if (action === 'pause') {
      delete room.heldAt;
      room.waitingFor = [];
    }
    if (room.heldAt !== undefined) room.playback.playing = false;
    this.evaluate(room, action === 'play' || action === 'episode');
    this.notify(room);
    return this.snapshot(room);
  }

  leave(id: string, user: string) {
    const room = this.member(id, user);
    if (user === room.ownerId) this.close(room);
    else {
      this.notify(room);
      this.removeViewer(room, user);
      room.accessVersion++;
    }
  }

  end(id: string, user: string) {
    this.close(this.member(id, user, true));
  }
}
