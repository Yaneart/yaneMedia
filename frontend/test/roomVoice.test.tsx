import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Room } from '../src/features/rooms/useRooms';
GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const mute = mock(() => {}),
  stop = mock(() => {});
mock.module('../src/features/friends/useFriends', () => ({ getVoiceSocket: () => ({}) }));
mock.module('../src/features/rooms/voice', () => ({
  joinVoice: (_: unknown, id: string, update: (value: unknown[]) => void) => {
    update([{ id, connected: true, speaking: true }]);
    return { mute, stop };
  },
}));
const { render, fireEvent, screen } = await import('@testing-library/react');
const { RoomVoice } = await import('../src/features/rooms/RoomVoice');
test('voice shortcut respects typing and repeat, mute suppresses the local ring, leave releases the call', () => {
  Object.assign(window, { RTCPeerConnection: class {}, AudioContext: class {} });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => {} },
  });
  const view = render(
    <>
      <textarea />
      <RoomVoice room={{ id: 'test', members: [] } as Room}>
        {(speakers) => <span>{speakers[0]?.speaking ? 'speaking' : 'silent'}</span>}
      </RoomVoice>
    </>,
  );
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  screen.getByText('speaking');
  const key = { code: 'KeyV', shiftKey: true };
  fireEvent.keyDown(screen.getByRole('textbox'), key);
  fireEvent.keyDown(window, { ...key, repeat: true });
  expect(mute).not.toHaveBeenCalled();
  fireEvent.keyDown(window, key);
  expect(mute).toHaveBeenCalledWith(true);
  screen.getByText('silent');
  fireEvent.click(screen.getByLabelText('Включить микрофон'));
  expect(mute).toHaveBeenCalledWith(false);
  fireEvent.click(screen.getByLabelText('Выйти из голосового чата'));
  fireEvent.keyDown(window, key);
  expect(mute).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);
  view.unmount();
});

const { useVoiceShortcut } = await import('../src/features/rooms/voiceShortcut');
test('custom shortcuts keep exact modifiers, survive a remount and can be cancelled or cleared', () => {
  const toggle = mock(() => {});
  function Fixture() {
    const { label, record, clear } = useVoiceShortcut(true, toggle);
    return (
      <>
        <button onClick={() => record(true)}>{label || 'none'}</button>
        <button onClick={clear}>clear</button>
      </>
    );
  }
  localStorage.setItem('yaneMedia.voice.shortcut', 'KeyZ');
  const first = render(<Fixture />);
  fireEvent.click(screen.getByText('Shift + Z'));
  fireEvent.keyDown(window, { code: 'KeyM' });
  first.unmount();
  const second = render(<Fixture />);
  screen.getByText('M');
  fireEvent.keyDown(window, { code: 'KeyM', shiftKey: true });
  expect(toggle).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { code: 'KeyM' });
  expect(toggle).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('M'));
  fireEvent.keyDown(window, { code: 'Escape' });
  fireEvent.click(screen.getByText('M'));
  fireEvent.keyDown(window, { code: 'F8', ctrlKey: true, altKey: true });
  screen.getByText('Ctrl + Alt + F8');
  fireEvent.keyDown(window, { code: 'F8', ctrlKey: true, altKey: true });
  expect(toggle).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('clear'));
  fireEvent.keyDown(window, { code: 'F8', ctrlKey: true, altKey: true });
  expect(toggle).toHaveBeenCalledTimes(2);
  second.unmount();
  localStorage.clear();
});
