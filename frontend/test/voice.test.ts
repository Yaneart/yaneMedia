import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { joinVoice } from '../src/features/rooms/voice';

GlobalRegistrator.register();
const original = {
  AudioContext: globalThis.AudioContext,
  RTCPeerConnection: globalThis.RTCPeerConnection,
};
afterAll(() => {
  Object.assign(globalThis, original);
});
afterAll(() => GlobalRegistrator.unregister());

test('a delayed end cannot stop the next microphone on the same socket', async () => {
  const close = mock(() => {});
  const stop = mock(() => {});
  const fail = mock(() => {});
  class Context {
    resume = async () => {};
    close = close;
    createAnalyser = () => ({});
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
  }
  const closePeer = mock(() => {});
  const addIceCandidate = mock(async (_candidate: RTCIceCandidateInit) => {});
  const turn = {
    urls: ['turn:example.org:3478?transport=udp'],
    username: 'test',
    credential: 'temporary',
  };
  let config: RTCConfiguration | undefined;
  class Connection {
    constructor(options: RTCConfiguration) {
      config = options;
    }
    remoteDescription?: RTCSessionDescriptionInit;
    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      this.remoteDescription = description;
    }
    addIceCandidate = addIceCandidate;
    createDataChannel = () => ({});
    addTrack = () => ({});
    setLocalDescription = async () => {};
    localDescription = { type: 'offer', sdp: 'sdp' };
    close = closePeer;
  }
  Object.assign(globalThis, { AudioContext: Context, RTCPeerConnection: Connection });
  const microphones: { enabled: boolean }[] = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      async getUserMedia() {
        const tracks = [{ stop, enabled: true }];
        microphones.push(tracks[0]);
        return { getTracks: () => tracks, getAudioTracks: () => tracks };
      },
    },
  });
  const sent: { room: string; type: string; attempt: string; peerAttempt?: string }[] = [];
  const socket = Object.assign(new EventTarget(), {
    readyState: WebSocket.OPEN,
    send: (data: string) => sent.push(JSON.parse(data)),
  });
  function receive(type: string, attempt: string, peerAttempt?: string, value?: string) {
    const data = JSON.stringify({
      room: 'r',
      turn: type === 'ready' ? turn : undefined,
      user: peerAttempt ? 'other' : 'me',
      value,
      type,
      attempt,
      peerAttempt,
    });
    socket.dispatchEvent(new MessageEvent('message', { data }));
  }
  async function join(radio = false) {
    const call = joinVoice(socket as unknown as WebSocket, 'r', () => {}, fail, '', false, radio);
    await Promise.resolve();
    const { type, attempt } = sent.at(-1)!;
    expect(type).toBe('join');
    return { ...call, attempt };
  }
  const first = await join();
  receive('ready', first.attempt);
  first.stop();
  expect(microphones[0].enabled).toBe(true);
  const next = await join(true);
  expect(microphones[1].enabled).toBe(false);
  next.mute(false, true);
  expect(microphones[1].enabled).toBe(true);
  next.mute(true, true);
  expect(microphones[1].enabled).toBe(false);
  await next.switchDevice('other');
  expect(microphones[2].enabled).toBe(false);
  receive('ended', first.attempt);
  receive('ready', next.attempt);
  receive('denied', first.attempt);
  expect(fail).not.toHaveBeenCalled();
  expect(next.attempt).not.toBe(first.attempt);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(1);
  receive('offerTo', next.attempt, 'remote');
  expect(config?.iceServers).toEqual([{ urls: expect.stringMatching(/^stun:/) }, turn]);
  await Promise.resolve();
  await Promise.resolve();
  expect(sent.at(-1)).toMatchObject({
    type: 'offer',
    attempt: next.attempt,
    peerAttempt: 'remote',
  });
  const candidate = { candidate: 'early' };
  receive('ice', next.attempt, 'remote', JSON.stringify(candidate));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(addIceCandidate).not.toHaveBeenCalled();
  receive('answer', next.attempt, 'remote', 'sdp');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(addIceCandidate).toHaveBeenCalledWith(candidate);
  next.stop();
  next.stop();
  expect(closePeer).toHaveBeenCalledTimes(1);
  expect(sent.at(-1)).toEqual({ room: 'r', type: 'leave', attempt: next.attempt });
  const kicked = await join();
  receive('ended', kicked.attempt);
  expect(fail).toHaveBeenCalledWith('');
  expect(sent.at(-1)?.type).toBe('join');
  await join();
  socket.dispatchEvent(new Event('close'));
  expect(fail).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(5);
  expect(close).toHaveBeenCalledTimes(4);
});
