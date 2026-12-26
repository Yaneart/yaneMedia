import type { YanePlayerElement } from '@yaneart/yaneplayer';

// Chrome supports this action ahead of TypeScript's DOM declarations.
const action = 'enterpictureinpicture' as MediaSessionAction;

export function bindAutomaticPictureInPicture(player: YanePlayerElement) {
  const session = navigator.mediaSession;
  if (!session) return;

  try {
    session.setActionHandler(action, async () => {
      const state = player.runtime?.getSnapshot();
      if (
        state?.playback !== 'playing' ||
        state.intent !== 'playing' ||
        !state.platform.mediaSessionActive ||
        !state.capabilities.pictureInPicture ||
        state.platform.pictureInPicture ||
        state.platform.pending
      )
        return;

      try {
        await player.requestPictureInPicture();
      } catch {
        // Permission can be denied or the source replaced during the request.
      }
    });
  } catch {
    // Browsers with partial Media Session support reject unknown actions.
    return;
  }
  return () => session.setActionHandler(action, null);
}
