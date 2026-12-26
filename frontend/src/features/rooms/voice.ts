type Diagnostics = { route?: 'direct' | 'relay'; receiving?: boolean };
export type Speaker = Diagnostics & {
  id: string;
  speaking: boolean;
  connected: boolean;
  muted?: boolean;
};

function monitor(context: AudioContext, stream: MediaStream, remote: boolean) {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  // Chromium needs a media element to start rendering an incoming WebRTC track.
  const audio = remote ? new Audio() : null;
  // Use the context resumed by the Join click for audible output.
  const gain = remote ? context.createGain() : null;
  if (audio && gain) {
    source.connect(gain);
    gain.connect(context.destination);
    audio.muted = true;
    audio.autoplay = true;
    audio.srcObject = stream;
  }
  const samples = new Float32Array(analyser.fftSize);
  let until = 0;
  return {
    getVolume() {
      return (gain?.gain.value ?? 1) * 100;
    },
    volume(value: number) {
      if (gain) gain.gain.value = value;
    },
    stop: () => {
      source.disconnect();
      gain?.disconnect();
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

type Peer = Diagnostics & {
  bytes?: number;
  attempt?: string;
  sender: RTCRtpSender;
  status: RTCDataChannel;
  muted: boolean;
  pc: RTCPeerConnection;
  meter?: ReturnType<typeof monitor>;
  queue: Promise<void>;
  candidates: RTCIceCandidateInit[];
};
type Signal = {
  turn?: RTCIceServer;
  room: string;
  type: string;
  user: string;
  value: string;
  attempt: string;
  peerAttempt?: string;
};

export function joinVoice(
  socket: WebSocket,
  room: string,
  update: (speakers: Speaker[]) => void,
  fail: (message: string) => void,
  device: string,
  sounds: boolean,
  muted = false,
) {
  const attempt = crypto.randomUUID();
  const context = new AudioContext();
  const iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  const peers = new Map<string, Peer>();
  let local: MediaStream | undefined;
  let meter: ReturnType<typeof monitor> | undefined;
  let self = '';
  let previous: Speaker[] = [];
  let stopped = false;
  let joined = false;
  let pending: MediaStream | undefined;
  function tone(...notes: number[]) {
    if (!sounds || context.state !== 'running') return;
    notes.forEach((frequency, i) => {
      const start = context.currentTime + i * 0.075;
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.045, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
      osc.connect(gain).connect(context.destination);
      osc.start(start);
      osc.stop(start + 0.16);
    });
  }
  function state(channel: RTCDataChannel) {
    if (channel.readyState === 'open') channel.send(muted ? 'off' : 'on');
  }

  const diagnostics = window.setInterval(() => {
    for (const peer of peers.values()) {
      if (peer.pc.connectionState !== 'connected') continue;
      void peer.pc
        .getStats()
        .then((stats) => {
          stats.forEach((stat) => {
            if (stat.type === 'transport' && stat.selectedCandidatePairId) {
              const pair = stats.get(stat.selectedCandidatePairId);
              const local = stats.get(pair?.localCandidateId);
              const remote = stats.get(pair?.remoteCandidateId);
              if (local && remote)
                peer.route =
                  local.candidateType === 'relay' || remote.candidateType === 'relay'
                    ? 'relay'
                    : 'direct';
            }
            if (stat.type === 'inbound-rtp' && stat.kind === 'audio') {
              peer.receiving = stat.bytesReceived > (peer.bytes ?? 0);
              peer.bytes = stat.bytesReceived;
            }
          });
        })
        .catch(() => {}); // Stats are optional and may race disconnect.
    }
  }, 2000);

  const timeout = window.setTimeout(() => error(), 30000);
  const timer = window.setInterval(() => {
    if (!self || !meter) return;
    const list: Speaker[] = [
      { id: self, connected: true, speaking: !muted && meter.speaking(), muted },
    ];
    for (const [id, { pc, meter, muted, route, receiving }] of peers)
      list.push({
        id,
        route,
        receiving,
        connected: pc.connectionState === 'connected',
        muted,
        speaking: !muted && (meter?.speaking() ?? false),
      });
    if (
      list.length !== previous.length ||
      list.some(
        ({ id, connected, speaking, muted, route, receiving }, i) =>
          id !== previous[i].id ||
          route !== previous[i].route ||
          receiving !== previous[i].receiving ||
          muted !== previous[i].muted ||
          connected !== previous[i].connected ||
          speaking !== previous[i].speaking,
      )
    ) {
      if (
        previous.length &&
        list.some((p) => p.connected && !previous.some((old) => old.id === p.id && old.connected))
      )
        tone(660, 880);
      previous = list;
      update(list);
    }
  }, 120);

  function send(type: string, to?: string, value?: string) {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(
        JSON.stringify({
          room,
          type,
          to,
          value,
          attempt,
          peerAttempt: to ? peers.get(to)?.attempt : undefined,
        }),
      );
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
    clearInterval(diagnostics);
    clearTimeout(timeout);
    window.removeEventListener('pagehide', error);
    socket.removeEventListener('close', error);
    socket.removeEventListener('message', receive);
    meter?.stop();
    local?.getTracks().forEach((track) => track.stop());
    for (const id of peers.keys()) drop(id);
    pending?.getTracks().forEach((t) => t.stop());
    if (self && sounds) {
      tone(523, 349);
      window.setTimeout(() => void context.close(), 260);
    } else void context.close();
    if (joined) send('leave');
  }
  function error() {
    if (stopped) return;
    stop();
    fail('Голосовая связь прервана. Подключитесь снова.');
  }
  function create(id: string, peerAttempt?: string) {
    const pc = new RTCPeerConnection({ iceServers });
    const status = pc.createDataChannel('mic', { negotiated: true, id: 0 });
    const sender = pc.addTrack(local!.getAudioTracks()[0], local!);
    const peer: Peer = {
      pc,
      status,
      sender,
      attempt: peerAttempt,
      muted: false,
      queue: Promise.resolve(),
      candidates: [],
    };
    status.onopen = () => state(status);
    status.onmessage = ({ data }) => {
      peer.muted = data === 'off';
    };
    peers.set(id, peer);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate && peers.get(id) === peer) send('ice', id, JSON.stringify(candidate));
    };
    pc.ontrack = ({ track }) => {
      if (peers.get(id) === peer && track.kind === 'audio' && !peer.meter)
        peer.meter = monitor(context, new MediaStream([track]), true);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && peers.get(id) === peer) {
        stop();
        fail('Не удалось установить голосовое соединение. Попробуйте другую сеть.');
      }
    };
    return peer;
  }
  async function negotiate({ type, user, value }: Signal, { pc, candidates }: Peer) {
    if (type === 'ice') {
      const candidate = JSON.parse(value);
      if (pc.remoteDescription) await pc.addIceCandidate(candidate);
      else if (candidates.length < 150) candidates.push(candidate);
      return;
    }
    if (type === 'offer' || type === 'answer') {
      await pc.setRemoteDescription({ type, sdp: value });
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate);
    }
    if (type === 'offerTo' || type === 'offer') {
      await pc.setLocalDescription();
      if (peers.get(user)?.pc === pc)
        send(pc.localDescription!.type, user, pc.localDescription!.sdp);
    }
  }
  function receive({ data }: MessageEvent) {
    if (typeof data !== 'string' || !data.startsWith('{')) return;
    const signal = JSON.parse(data) as Signal;
    if (signal.room !== room || signal.attempt !== attempt || !joined) return;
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
      if (signal.turn) iceServers.push(signal.turn);
      tone(440, 659);
      clearTimeout(timeout);
      return;
    }
    if (type === 'left') return drop(user);
    const peer =
      peers.get(user) ??
      (type === 'offerTo' || type === 'wait' ? create(user, signal.peerAttempt) : undefined);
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
    .getUserMedia({ audio: device ? { deviceId: { ideal: device } } : true })
    .then((stream) => {
      if (stopped) return stream.getTracks().forEach((track) => track.stop());
      local = stream;
      stream.getAudioTracks()[0].enabled = !muted;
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
    device() {
      return local?.getAudioTracks()[0].getSettings().deviceId;
    },
    setSounds(value: boolean) {
      sounds = value;
    },
    getVolume(id: string) {
      return peers.get(id)?.meter?.getVolume();
    },
    volume(id: string, value: number) {
      peers.get(id)?.meter?.volume(value);
    },
    async switchDevice(id: string) {
      if (!local || stopped || pending) return;
      const next = await navigator.mediaDevices.getUserMedia({
        audio: id ? { deviceId: { exact: id } } : true,
      });
      const track = next.getAudioTracks()[0];
      if (stopped) {
        track.stop();
        return;
      }
      pending = local;
      track.enabled = !muted;
      const old = local;
      try {
        const updated = monitor(context, next, false);
        local = next;
        await Promise.all(
          [...peers.values()].map((p) =>
            p.sender.replaceTrack(track).catch((e) => {
              if (p.pc.signalingState !== 'closed') throw e;
            }),
          ),
        );
        if (stopped) {
          updated.stop();
          return;
        }
        track.onended = error;
        meter?.stop();
        meter = updated;
      } catch (e) {
        track.stop();
        error();
        throw e;
      } finally {
        pending = undefined;
        old.getTracks().forEach((t) => t.stop());
      }
    },
    mute(value: boolean, silent = false) {
      if (muted === value) return;
      muted = value;
      if (pending) pending.getAudioTracks()[0].enabled = !muted;
      if (local) local.getAudioTracks()[0].enabled = !muted;
      for (const peer of peers.values()) state(peer.status);
      if (!silent) tone(muted ? 370 : 740);
    },
  };
}
