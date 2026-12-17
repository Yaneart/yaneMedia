export type Speaker = { id: string; speaking: boolean; connected: boolean };

function monitor(context: AudioContext, stream: MediaStream, remote: boolean) {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  // Chromium needs a media element to start rendering an incoming WebRTC track.
  const audio = remote ? new Audio() : null;
  if (audio) {
    audio.autoplay = true;
    audio.srcObject = stream;
  }
  const samples = new Float32Array(analyser.fftSize);
  let until = 0;
  return {
    stop: () => {
      source.disconnect();
      if (audio) audio.srcObject = null;
    },
    speaking() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const x of samples) sum += x * x;
      if (sum / samples.length > 0.0004) until = performance.now() + 300;
      return performance.now() < until;
    },
  };
}

type Peer = { pc: RTCPeerConnection; meter?: ReturnType<typeof monitor>; queue: Promise<void> };
type Signal = { room: string; type: string; user: string; value: string };

export function joinVoice(
  socket: WebSocket,
  room: string,
  update: (speakers: Speaker[]) => void,
  fail: (message: string) => void,
) {
  const context = new AudioContext();
  const peers = new Map<string, Peer>();
  let local: MediaStream | undefined;
  let meter: ReturnType<typeof monitor> | undefined;
  let self = '';
  let previous: Speaker[] = [];
  let stopped = false;
  let joined = false;
  const timeout = window.setTimeout(() => error(), 30000);
  const timer = window.setInterval(() => {
    if (!self || !meter) return;
    const list = [{ id: self, connected: true, speaking: meter.speaking() }];
    for (const [id, { pc, meter }] of peers)
      list.push({
        id,
        connected: pc.connectionState === 'connected',
        speaking: meter?.speaking() ?? false,
      });
    if (
      list.length !== previous.length ||
      list.some(
        ({ id, connected, speaking }, i) =>
          id !== previous[i].id ||
          connected !== previous[i].connected ||
          speaking !== previous[i].speaking,
      )
    ) {
      previous = list;
      update(list);
    }
  }, 120);

  function send(type: string, to?: string, value?: string) {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ room, type, to, value }));
  }
  function drop(id: string) {
    const peer = peers.get(id);
    peers.delete(id);
    peer?.meter?.stop();
    peer?.pc.close();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(timeout);
    window.removeEventListener('pagehide', error);
    socket.removeEventListener('close', error);
    socket.removeEventListener('message', receive);
    local?.getTracks().forEach((track) => track.stop());
    for (const id of peers.keys()) drop(id);
    void context.close();
    if (joined) send('leave');
  }
  function error() {
    if (stopped) return;
    stop();
    fail('Голосовая связь прервана. Подключитесь снова.');
  }
  function create(id: string) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const peer: Peer = { pc, queue: Promise.resolve() };
    peers.set(id, peer);
    pc.addTrack(local!.getAudioTracks()[0], local!);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && peers.get(id) === peer) send('ice', id, JSON.stringify(candidate));
    };
    pc.ontrack = ({ track }) => {
      if (peers.get(id) === peer && track.kind === 'audio' && !peer.meter)
        peer.meter = monitor(context, new MediaStream([track]), true);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && peers.get(id) === peer) error();
    };
    return peer;
  }
  async function negotiate({ type, user, value }: Signal, { pc }: Peer) {
    if (type === 'ice') {
      await pc.addIceCandidate(JSON.parse(value));
      return;
    }
    if (type === 'offer' || type === 'answer') await pc.setRemoteDescription({ type, sdp: value });
    if (type === 'offerTo' || type === 'offer') {
      await pc.setLocalDescription();
      if (peers.get(user)?.pc === pc)
        send(pc.localDescription!.type, user, pc.localDescription!.sdp);
    }
  }
  function receive({ data }: MessageEvent) {
    if (typeof data !== 'string' || !data.startsWith('{')) return;
    const signal = JSON.parse(data) as Signal;
    if (signal.room !== room || !joined) return;
    const { type, user } = signal;
    if (type === 'ended' || type === 'denied') {
      joined = false;
      stop();
      return fail(
        type === 'ended' ? '' : 'Вход недоступен. Проверьте, не подключены ли вы в другой вкладке.',
      );
    }
    if (type === 'ready') {
      self = user;
      clearTimeout(timeout);
      return;
    }
    if (type === 'left') return drop(user);
    const peer =
      peers.get(user) ?? (type === 'offerTo' || type === 'wait' ? create(user) : undefined);
    if (peer)
      peer.queue = peer.queue
        .then(() => negotiate(signal, peer))
        .catch(() => {
          if (peers.get(user) === peer) error();
        });
  }
  window.addEventListener('pagehide', error);
  socket.addEventListener('close', error);
  socket.addEventListener('message', receive);
  void context.resume().catch(error);
  void navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      if (stopped) return stream.getTracks().forEach((track) => track.stop());
      local = stream;
      stream.getAudioTracks()[0].onended = error;
      meter = monitor(context, stream, false);
      joined = true;
      send('join');
    })
    .catch(() => {
      if (stopped) return;
      stop();
      fail('Микрофон недоступен. Проверьте устройство и разрешение браузера.');
    });
  return {
    stop,
    mute(muted: boolean) {
      if (local) local.getAudioTracks()[0].enabled = !muted;
    },
  };
}
