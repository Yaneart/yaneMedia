import type { turnServer } from '../../src/rooms/turn';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { FriendsService } from '../../src/friends/friends.service';
import { FriendsSocket } from '../../src/friends/friends.socket';
import { RoomsService } from '../../src/rooms/rooms.service';
import { Voice } from '../../src/rooms/voice';

it('routes signals only between joined sockets and stops on removal, disconnect or room end', () => {
  const voice = new Voice((room, id) => room === 'r' && id !== 'outsider');
  function client(id: string) {
    const send = jest.fn();
    const socket = { send, readyState: WebSocket.OPEN } as unknown as WebSocket;
    const message = (type: string, to?: string) =>
      voice.message(
        id,
        socket,
        JSON.stringify({ room: 'r', type, to, user: 'spoof', value: 'sdp' }),
      );
    return { socket, message, send };
  }
  const a = client('a'),
    b = client('b'),
    other = client('b'),
    outsider = client('outsider');
  a.message('join');
  outsider.message('join');
  expect(outsider.send).toHaveBeenCalledWith(expect.stringContaining('denied'));
  a.message('offer', 'b');
  expect(b.send).not.toHaveBeenCalled();
  b.message('join');
  expect(a.send).toHaveBeenLastCalledWith(expect.stringContaining('offerTo'));
  other.message('join');
  expect(other.send).toHaveBeenLastCalledWith(expect.stringContaining('denied'));
  a.send.mockClear();
  other.message('answer', 'a');
  expect(a.send).not.toHaveBeenCalled();
  b.message('answer', 'a');
  expect(a.send).toHaveBeenCalledWith(
    JSON.stringify({ room: 'r', type: 'answer', user: 'b', value: 'sdp' }),
  );
  voice.remove('r', 'b');
  expect(a.send).toHaveBeenLastCalledWith(expect.stringContaining('left'));
  b.message('ice', 'a');
  expect(a.send).toHaveBeenCalledTimes(2);
  b.message('join');
  voice.disconnect(b.socket);
  expect(a.send).toHaveBeenLastCalledWith(expect.stringContaining('left'));
  voice.remove('r');
  expect(a.send).toHaveBeenLastCalledWith(expect.stringContaining('ended'));
});

it('ignores late leave and ICE for a previous join on the same socket', () => {
  const voice = new Voice(() => true);
  const send = jest.fn();
  const socket = { send, readyState: WebSocket.OPEN } as unknown as WebSocket;
  const peerSend = jest.fn();
  const peer = { send: peerSend, readyState: WebSocket.OPEN } as unknown as WebSocket;
  const message = (type: string, attempt: string) =>
    voice.message('a', socket, JSON.stringify({ room: 'r', type, attempt }));
  message('join', 'old');
  message('leave', 'old');
  expect(send).toHaveBeenCalledTimes(1);
  message('join', 'new');
  expect(send).toHaveBeenLastCalledWith(expect.stringContaining('"attempt":"new"'));
  message('leave', 'old');
  voice.message('b', peer, JSON.stringify({ room: 'r', type: 'join', attempt: 'b1' }));
  expect(send).toHaveBeenLastCalledWith(expect.stringContaining('offerTo'));
  expect(peerSend).toHaveBeenLastCalledWith(expect.stringContaining('"peerAttempt":"new"'));
  send.mockClear();
  for (const peerAttempt of ['old', 'new'])
    voice.message(
      'b',
      peer,
      JSON.stringify({
        room: 'r',
        type: 'ice',
        attempt: 'b1',
        to: 'a',
        peerAttempt,
        value: 'candidate',
      }),
    );
  expect(send).toHaveBeenCalledTimes(1);
  message('leave', 'new');
  expect(peerSend).toHaveBeenLastCalledWith(expect.stringContaining('left'));
  voice.disconnect(peer);
  expect(voice['calls'].size).toBe(0);
});

it.each([true, false])('clears active voice calls on destroy (socket first: %s)', (socketFirst) => {
  const transport = new FriendsSocket(
    {} as never,
    {} as never,
    {} as never,
    { loggedOut: new EventEmitter() } as never,
    {} as never,
  );
  const friends = { accessRevoked: new EventEmitter(), refreshRooms: jest.fn() };
  const rooms = new RoomsService(friends as unknown as FriendsService, transport);
  rooms.onModuleInit();
  const room = rooms.create('a', { control: 'owner', mediaRef: 'test', episode: null }).id;
  const socket = {
    send: jest.fn(),
    readyState: Number(WebSocket.OPEN),
    terminate: jest.fn(() => {
      socket.readyState = WebSocket.CLOSED;
    }),
  };
  const ws = socket as unknown as WebSocket;
  transport['peers'].set('a', new Set([{ socket: ws, alive: true, hash: 'hash' }]));
  transport.voice.emit('message', 'a', ws, JSON.stringify({ room, type: 'join' }));
  expect(rooms['voice']['calls'].size).toBe(1);
  if (socketFirst) transport.onModuleDestroy();
  rooms.onModuleDestroy();
  rooms.onModuleDestroy();
  if (!socketFirst) transport.onModuleDestroy();
  expect(rooms['voice']['calls'].size).toBe(0);
  expect(rooms['rooms'].size).toBe(0);
  expect(transport.voice.eventNames()).toEqual([]);
  expect(socket.terminate).toHaveBeenCalledTimes(1);
  expect(socket.send).toHaveBeenCalledTimes(socketFirst ? 1 : 2);
});

it('issues temporary TURN credentials only to the admitted socket', () => {
  const voice = new Voice((_room, user) => user !== 'outside', {
    host: 'example.org',
    secret: 'a'.repeat(64),
  });
  const join = (user: string) => {
    const send = jest.fn<void, [string]>();
    voice.message(
      user,
      { send, readyState: WebSocket.OPEN } as unknown as WebSocket,
      JSON.stringify({ type: 'join', room: 'r', turn: { urls: 'untrusted' } }),
    );
    return send.mock.calls.map(
      ([data]) => JSON.parse(data) as { turn?: ReturnType<typeof turnServer> },
    );
  };
  expect(join('outside')[0].turn).toBeUndefined();
  const [ready] = join('member');
  if (!ready.turn) throw new Error('Missing TURN credentials');
  expect(ready.turn.urls).toEqual([
    'turn:example.org:3478?transport=udp',
    'turn:example.org:3478?transport=tcp',
  ]);
  expect(Number(ready.turn.username.split(':')[0])).toBeCloseTo(
    Math.floor(Date.now() / 1000) + 21600,
    -1,
  );
  expect(ready.turn.credential).toMatch(/^[A-Za-z0-9+/]{27}=$/);
  expect(ready.turn.username).not.toContain('member');
  const [other, wait] = join('other');
  expect(other.turn?.username).not.toBe(ready.turn.username);
  expect(wait.turn).toBeUndefined();
  expect(join('member')[0].turn).toBeUndefined();
});

it('expires a call before the next cleanup tick even when a signal arrives first', () => {
  const rooms = new RoomsService(
    { refreshRooms: jest.fn() } as unknown as FriendsService,
    {} as FriendsSocket,
  );
  const { id: room, expiresAt } = rooms.create('a', {
    control: 'owner',
    mediaRef: 'test',
    episode: null,
  });
  const send = jest.fn();
  const socket = { send, readyState: WebSocket.OPEN } as unknown as WebSocket;
  const message = (type: string) =>
    rooms['voice'].message('a', socket, JSON.stringify({ room, type }));
  message('join');
  const clock = jest.spyOn(Date, 'now').mockReturnValue(expiresAt);
  try {
    message('ice');
    expect(send).toHaveBeenLastCalledWith(expect.stringContaining('ended'));
    message('join');
    expect(send).toHaveBeenLastCalledWith(expect.stringContaining('denied'));
  } finally {
    clock.mockRestore();
  }
});
