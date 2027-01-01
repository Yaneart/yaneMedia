import { turnServer, type loadTurn } from './turn';
import { WebSocket } from 'ws';

type Participant = { socket: WebSocket; attempt?: string };

function send(
  { socket, attempt }: Participant,
  room: string,
  type: string,
  user?: string,
  value?: string,
  peerAttempt?: string,
  turn?: ReturnType<typeof turnServer>,
) {
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ room, type, user, value, attempt, peerAttempt, turn }));
}

export class Voice {
  private calls = new Map<string, Map<string, Participant>>();
  constructor(
    private member: (room: string, user: string) => boolean,
    private readonly turn?: ReturnType<typeof loadTurn>,
  ) {}

  message = (user: string, socket: WebSocket, raw: string) => {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;
    const { room, type, to, value, attempt, peerAttempt } = data as Record<string, unknown>;
    if (typeof room !== 'string' || room.length > 64) return;
    if (attempt !== undefined && (typeof attempt !== 'string' || !attempt || attempt.length > 64))
      return;
    const call = this.calls.get(room);
    if (type === 'join') {
      const participant = { socket, attempt };
      if (!this.member(room, user) || call?.has(user)) return send(participant, room, 'denied');
      this.disconnect(socket);
      const peers = this.calls.get(room) ?? new Map<string, Participant>();
      this.calls.set(room, peers);
      send(
        participant,
        room,
        'ready',
        user,
        undefined,
        undefined,
        this.turn && turnServer(this.turn, user),
      );
      for (const [id, peer] of peers) {
        send(participant, room, 'wait', id, undefined, peer.attempt);
        send(peer, room, 'offerTo', user, undefined, attempt);
      }
      peers.set(user, participant);
      return;
    }
    const sender = call?.get(user);
    if (
      !call ||
      sender?.socket !== socket ||
      sender.attempt !== attempt ||
      !this.member(room, user)
    )
      return;
    if (type === 'leave') return this.remove(room, user, false);
    if (typeof to !== 'string' || to === user || typeof value !== 'string') return;
    const target = call.get(to);
    if (sender.attempt && target?.attempt !== peerAttempt) return;
    if (target && (type === 'offer' || type === 'answer' || type === 'ice'))
      send(target, room, type, user, value);
  };

  disconnect = (socket: WebSocket) => {
    for (const [room, call] of this.calls)
      for (const [id, peer] of call) if (peer.socket === socket) return this.remove(room, id);
  };

  remove(room: string, user?: string, notifyUser = true) {
    const call = this.calls.get(room);
    if (!call) return;
    if (!user) {
      for (const peer of call.values()) send(peer, room, 'ended');
      this.calls.delete(room);
      return;
    }
    const participant = call.get(user);
    if (!participant) return;
    call.delete(user);
    if (notifyUser) send(participant, room, 'ended');
    for (const peer of call.values()) send(peer, room, 'left', user);
    if (!call.size) this.calls.delete(room);
  }
}
