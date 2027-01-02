import { createRoot } from 'react-dom/client';
import { MediaVideoRenderer } from '../../src/widgets/media-player/ui/MediaVideoRenderer';
import { createLocalPlayback } from '../../src/features/companion/model/localPlayback';
import { hello } from '../../src/features/companion/api/companionClient';
import {
  closeLocalController,
  heartbeatLocalController,
} from '../../src/features/companion/api/companionAdmission';
import { version } from '@yaneart/yaneplayer';

const review = ((window as any).review = {
  version,
  ready: false,
  errors: [],
  progress: [],
  player: () => document.querySelector('yane-player'),
});
const stand = await fetch('/review-info').then((r) => r.json());
const root = createRoot(document.getElementById('root')!);
const lifetime = new AbortController();
const common = {
  mediaTitle: 'Rendition integration',
  shouldAutoPlay: true,
  initialPositionSeconds: 14,
  onReady: () => {
    review.ready = true;
  },
  onError: () => review.errors.push('player'),
  onProgress: (...args: unknown[]) => review.progress.push(args),
  onPlay: () => {},
  onPause: () => {},
};

const handshake = await hello(lifetime.signal);
const controller = {
  token: stand.token,
  bootId: handshake.bootId,
  capabilities: handshake.capabilities,
};
const adapter = createLocalPlayback(controller, stand.sessionId, lifetime.signal);
const { playback } = await adapter.prepare(stand.fileRef, 14, lifetime.signal);
review.source = playback.source;
const heartbeat = setInterval(() => {
  void heartbeatLocalController(controller, lifetime.signal).catch(() => {});
}, 20_000);
review.stop = async () => {
  clearInterval(heartbeat);
  root.unmount();
  lifetime.abort();
  await closeLocalController(controller);
};
root.render(
  <MediaVideoRenderer
    {...common}
    source={{
      sourceRef: 'local-review',
      kind: 'hls',
      provider: 'torrent',
      label: 'Fixture',
      url: playback.source.url,
      availability: 'available',
      browserSupported: true,
    }}
    localPlayback={playback}
  />,
);
