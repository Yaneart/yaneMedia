import { WebSocket } from 'ws';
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
