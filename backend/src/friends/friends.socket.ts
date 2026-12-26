import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { parse } from 'cookie';
import { and, eq, isNotNull, or } from 'drizzle-orm';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthRepository } from '../auth/auth.repository';
import { SessionGuard } from '../auth/guards/session.guard';
import { SESSION_COOKIE_NAME } from '../auth/session-cookie';
import { hashToken, isToken } from '../auth/token';
import { DatabaseService } from '../database/database.service';
import { friendships as f, sharedWatching, hiddenPresence } from './friendship.entity';

type Watching = { title: string; watchId?: string; roomId?: string; content?: string };
type Connection = {
  socket: WebSocket;
  hash: string;
  alive: boolean;
  visible?: boolean;
  focused?: boolean;
  receipts?: Map<string, () => void>;
  watching?: Watching;
  grace?: NodeJS.Timeout;
};

@Injectable()
export class FriendsSocket implements OnModuleInit, OnModuleDestroy {
  readonly voice = new EventEmitter<{
    message: [string, WebSocket, string];
    disconnect: [WebSocket];
  }>();
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 16384 });
  private readonly peers = new Map<string, Set<Connection>>();
  private timer?: NodeJS.Timeout;
  private http?: Server;

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly guard: SessionGuard,
    private readonly auth: AuthRepository,
    private readonly database: DatabaseService,
  ) {}

  onModuleInit() {
    this.http = this.host.httpAdapter.getHttpServer() as Server;
    this.http.on('upgrade', this.upgrade);
    this.auth.loggedOut.on('session', this.logout);
    this.timer = setInterval(() => this.heartbeat(), 15000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.http?.off('upgrade', this.upgrade);
    this.auth.loggedOut.off('session', this.logout);
    for (const peers of this.peers.values())
      for (const peer of peers) {
        clearTimeout(peer.grace);
        peer.socket.terminate();
      }
    this.peers.clear();
    this.server.close();
  }

  private upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const token = parse(request.headers.cookie ?? '')[SESSION_COOKIE_NAME];
    if (
      request.url !== '/api/v1/friends/live' ||
      request.headers.origin !== this.config.getOrThrow<string>('FRONTEND_ORIGIN') ||
      !isToken(token)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.on('error', () => socket.destroy());
    void this.guard
      .findUser(token)
      .then((user) => {
        if (!user) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          return;
        }
        this.server.handleUpgrade(request, socket, head, (ws) => {
          const peer: Connection = { socket: ws, hash: hashToken(token), alive: true };
          const peers = this.peers.get(user.id) ?? new Set<Connection>();
          peers.add(peer);
          this.peers.set(user.id, peers);
          ws.on('error', () => ws.terminate());
          ws.on('pong', () => {
            peer.alive = true;
          });
          let start = Date.now();
          let count = 0;
          ws.on('message', (data, binary) => {
            if (Date.now() - start >= 5000) {
              start = Date.now();
              count = 0;
            }
            if (++count > 150) return ws.close(1008);
            if (!binary && ws.readyState === WebSocket.OPEN && Buffer.isBuffer(data)) {
              const message = data.toString();
              if (message === 'focused' || message === 'visible' || message === 'hidden') {
                peer.visible = message !== 'hidden';
                peer.focused = message === 'focused';
              } else if (message.startsWith('received:')) {
                peer.receipts?.get(message.slice(9))?.();
              } else if (message.startsWith('watching:')) {
                // Keep the legacy title-only message. Room ID and solo content stay private.
                const [name, roomId, content] = message.slice(9).split('\n');
                const title = name.trim();
                if (
                  title.length <= 300 &&
                  (title !== (peer.watching?.title ?? '') ||
                    roomId !== peer.watching?.roomId ||
                    content !== peer.watching?.content)
                ) {
                  peer.watching = title
                    ? {
                        title,
                        roomId,
                        content,
                        watchId: roomId || content ? randomUUID() : undefined,
                      }
                    : undefined;
                  peers.delete(peer);
                  peers.add(peer);
                  this.presenceChanged(user.id, false, true);
                }
              } else this.voice.emit('message', user.id, ws, message);
            }
          });
          ws.on('close', () => {
            if (peer.watching) {
              peer.watching = undefined;
              this.presenceChanged(user.id, false, true);
            }
            this.voice.emit('disconnect', ws);
            if (this.peers.get(user.id)?.has(peer))
              peer.grace = setTimeout(() => this.remove(user.id, peer), 10000);
          });
          if (peers.size === 1) this.presenceChanged(user.id);
        });
      })
      .catch(() => socket.destroy());
  };

  private logout = (hash: string) => {
    for (const [id, peers] of this.peers)
      for (const peer of peers) if (peer.hash === hash) this.remove(id, peer);
  };

  private remove(id: string, peer: Connection) {
    const peers = this.peers.get(id);
    if (!peers?.delete(peer)) return;
    clearTimeout(peer.grace);
    this.voice.emit('disconnect', peer.socket);
    peer.socket.close(4001);
    if (peer.watching) {
      peer.watching = undefined;
      this.presenceChanged(id, false, true);
    }
    if (!peers.size) {
      this.peers.delete(id);
      this.presenceChanged(id);
    }
  }

  private heartbeat() {
    const checked = new Set<string>();
    for (const peers of this.peers.values())
      for (const peer of peers) {
        if (peer.socket.readyState !== WebSocket.OPEN) continue;
        if (!peer.alive) peer.socket.terminate();
        else {
          peer.alive = false;
          peer.socket.ping();
        }
        if (checked.has(peer.hash)) continue;
        checked.add(peer.hash);
        void this.auth
          .findUserBySessionHash(peer.hash, new Date())
          .then((user) => {
            if (!user) this.logout(peer.hash);
          })
          .catch(() => this.logout(peer.hash));
      }
  }

  watching(id: string) {
    let latest: Watching | undefined;
    for (const peer of this.peers.get(id) ?? []) if (peer.watching) latest = peer.watching;
    return latest;
  }

  clearWatching(id: string) {
    for (const peer of this.peers.get(id) ?? []) peer.watching = undefined;
  }

  online(id: string) {
    return this.peers.has(id);
  }

  async showNotice(id: string, tag: string, notice: object | null) {
    const visible = [...(this.peers.get(id) ?? [])].filter(
      (peer) => peer.visible && peer.socket.readyState === WebSocket.OPEN,
    );
    const peer = visible.find((peer) => peer.focused) ?? visible[0];
    if (!peer) return false;
    if (!notice) return true;
    // A sleeping tab may still have an open connection. Fall back to Push without a receipt.
    return new Promise<boolean>((resolve) => {
      const finish = (received: boolean) => {
        clearTimeout(timer);
        peer.receipts?.delete(tag);
        resolve(received);
      };
      const timer = setTimeout(() => finish(false), 2000);
      peer.receipts ??= new Map();
      peer.receipts.set(tag, () => finish(true));
      peer.socket.send('notice:' + JSON.stringify({ ...notice, id: tag }));
    });
  }

  notify(id: string, event = 'refresh') {
    for (const peer of this.peers.get(id) ?? [])
      if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(event);
  }

  presenceChanged(id: string, visibilityChanged = false, watchingChanged = false) {
    void this.database.db
      .select({
        from: f.requesterId,
        to: f.recipientId,
        sharing: sharedWatching.userId,
        hidden: hiddenPresence.userId,
      })
      .from(f)
      .leftJoin(sharedWatching, eq(sharedWatching.userId, id))
      .leftJoin(hiddenPresence, eq(hiddenPresence.userId, id))
      .where(and(isNotNull(f.acceptedAt), or(eq(f.requesterId, id), eq(f.recipientId, id))))
      .then((rows) => {
        for (const row of rows)
          if (visibilityChanged || (watchingChanged ? row.sharing : !row.hidden))
            this.notify(row.from === id ? row.to : row.from);
      })
      .catch((error: unknown) => Logger.error(error, FriendsSocket.name));
  }
}
