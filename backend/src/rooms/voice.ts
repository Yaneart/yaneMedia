import { WebSocket } from 'ws';

function send(socket: WebSocket, room: string, type: string, user?: string, value?: string) {
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ room, type, user, value }));
}

export class Voice {
  private calls = new Map<string, Map<string, WebSocket>>();
  constructor(private member: (room: string, user: string) => boolean) {}

  message = (user: string, socket: WebSocket, raw: string) => {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;
    const { room, type, to, value } = data as Record<string, unknown>;
    if (typeof room !== 'string' || room.length > 64) return;
    const call = this.calls.get(room);
    if (type === 'join') {
      if (!this.member(room, user) || call?.has(user)) return send(socket, room, 'denied');
      this.disconnect(socket);
      const peers = this.calls.get(room) ?? new Map<string, WebSocket>();
      this.calls.set(room, peers);
      send(socket, room, 'ready', user);
      for (const [id, peer] of peers) {
        send(socket, room, 'wait', id);
        send(peer, room, 'offerTo', user);
      }
      peers.set(user, socket);
      return;
    }
    if (!call || call.get(user) !== socket) return;
    if (type === 'leave') return this.remove(room, user);
    if (typeof to !== 'string' || to === user || typeof value !== 'string') return;
    const target = call.get(to);
    if (target && (type === 'offer' || type === 'answer' || type === 'ice'))
      send(target, room, type, user, value);
  };

  disconnect = (socket: WebSocket) => {
    for (const [room, call] of this.calls)
      for (const [id, peer] of call) if (peer === socket) return this.remove(room, id);
  };

  remove(room: string, user?: string) {
    const call = this.calls.get(room);
    if (!call) return;
    if (!user) {
      for (const socket of call.values()) send(socket, room, 'ended');
      this.calls.delete(room);
      return;
    }
    const socket = call.get(user);
    if (!socket) return;
    call.delete(user);
    send(socket, room, 'ended');
    for (const peer of call.values()) send(peer, room, 'left', user);
    if (!call.size) this.calls.delete(room);
  }
}
