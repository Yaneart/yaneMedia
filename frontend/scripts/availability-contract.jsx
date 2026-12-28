import { createRoot } from 'react-dom/client';
import { isMediaAvailabilityProgressDto } from '../src/entities/media-source/api/mediaAvailabilityDto';
import { mapMediaAvailability } from '../src/entities/media-source/api/mapMediaAvailability';
import { MediaPlayer } from '../src/widgets/media-player/ui/MediaPlayer';

const root = createRoot(document.body.appendChild(document.createElement('main')));
const noop = () => {};
window.launch = (availability, kind) => {
  if (!isMediaAvailabilityProgressDto({ state: 'complete', availability }))
    throw Error('Invalid DTO');
  const source = mapMediaAvailability(availability).sources.find((s) => s.kind === kind);
  if (!source) throw Error('Missing ' + kind);
  root.render(
    <MediaPlayer
      key={kind}
      mediaTitle="North"
      source={source}
      isStarted
      shouldAutoPlay
      initialPositionSeconds={0}
      status="ready"
      onStart={noop}
      onReady={noop}
      onPlay={noop}
      onPause={noop}
      onError={() => {
        throw Error('Playback failed');
      }}
      onProgress={(position) => {
        window.position = position;
      }}
    />,
  );
};
