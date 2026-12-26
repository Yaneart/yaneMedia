import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const mute = mock((_value: boolean, _silent?: boolean) => {}),
  stop = mock(() => {});
const joined: WebSocket[] = [];
mock.module('../src/features/rooms/voice', () => ({
  joinVoice: (socket: WebSocket, id: string, update: (value: unknown[]) => void) => {
    joined.push(socket);
    update([{ id, connected: true, speaking: true }]);
    return { mute, stop };
  },
}));
const { render, fireEvent, screen } = await import('@testing-library/react');
const { RoomVoice } = await import('../src/features/rooms/RoomVoice');
test('voice shortcut respects typing and repeat, mute suppresses the local ring, leave releases the call', () => {
  setupVoice();
  let current: WebSocket | undefined = {} as WebSocket;
  const view = render(
    <>
      <textarea />
      <RoomVoice getVoiceSocket={() => current} room={{ id: 'test', members: [] }}>
        {(speakers) => <span>{speakers[0]?.speaking ? 'speaking' : 'silent'}</span>}
      </RoomVoice>
    </>,
  );
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  screen.getByText('speaking');
  mute.mockClear();
  const key = { code: 'KeyV', shiftKey: true };
  fireEvent.keyDown(screen.getByRole('textbox'), key);
  fireEvent.keyDown(window, { ...key, repeat: true });
  expect(mute).not.toHaveBeenCalled();
  fireEvent.keyDown(window, key);
  expect(mute).toHaveBeenCalledWith(true, false);
  screen.getByText('silent');
  fireEvent.click(screen.getByLabelText('Включить микрофон'));
  expect(mute).toHaveBeenCalledWith(false, false);
  fireEvent.click(screen.getByLabelText('Выйти из голосового чата'));
  fireEvent.keyDown(window, key);
  expect(mute).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(joined[0]).toBe(current);
  current = undefined;
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  screen.getByText(/Нет связи с комнатой/);
  expect(joined).toHaveLength(1);
  current = {} as WebSocket;
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  expect(joined[1]).toBe(current);
  view.unmount();
});

const { useVoiceShortcut } = await import('../src/features/rooms/voiceShortcut');
test('voice shortcut preserves player focus and uses the player shortcut ring policy', () => {
  const toggle = mock(() => {});
  function Fixture() {
    useVoiceShortcut(true, toggle);
    return (
      <div className="yp-player" tabIndex={0}>
        <button>Fullscreen</button>
      </div>
    );
  }
  const view = render(<Fixture />);
  const button = screen.getByText('Fullscreen');
  const region = button.parentElement!;
  for (const target of [region, button]) {
    target.focus();
    fireEvent.keyDown(target, { code: 'Tab' });
    expect(region.hasAttribute('data-shortcut-focus')).toBe(false);
    fireEvent.keyDown(target, { code: 'KeyV', shiftKey: true });
    expect(region.hasAttribute('data-shortcut-focus')).toBe(true);
    expect(document.activeElement).toBe(target);
    region.removeAttribute('data-shortcut-focus');
  }
  expect(toggle).toHaveBeenCalledTimes(2);
  view.unmount();
});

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

test('radio requires a fresh hold after release, blur, manual mute or reconnect', () => {
  setupVoice();
  localStorage.setItem('yaneMedia.voice.radio', 'on');
  localStorage.setItem('yaneMedia.voice.talkShortcut', 'Ctrl+KeyB');
  const view = render(
    <>
      <textarea />
      <RoomVoice getVoiceSocket={() => ({}) as WebSocket} room={{ id: 'r', members: [] }}>
        {(list) => <span>{list[0]?.speaking ? 'speaking' : 'silent'}</span>}
      </RoomVoice>
    </>,
  );
  const key = { code: 'KeyB', ctrlKey: true };
  const press = () => fireEvent.keyDown(window, key);
  const lock = () => fireEvent.keyDown(window, { code: 'KeyV', shiftKey: true });
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  expect(mute).toHaveBeenLastCalledWith(true, true);
  fireEvent.keyDown(screen.getByRole('textbox'), key);
  screen.getByText('silent');
  press();
  expect(mute).toHaveBeenLastCalledWith(false, true);
  screen.getByText('speaking');
  fireEvent.keyUp(window, { code: 'ControlLeft' });
  expect(mute).toHaveBeenLastCalledWith(true, true);
  fireEvent.keyDown(window, { ...key, repeat: true });
  screen.getByText('silent');
  press();
  fireEvent.keyUp(screen.getByRole('textbox'), { code: 'KeyB' });
  screen.getByText('silent');
  press();
  fireEvent.blur(window);
  screen.getByText('silent');
  press();
  lock();
  press();
  screen.getByText('silent');
  lock();
  screen.getByText('silent');
  press();
  screen.getByText('speaking');
  fireEvent.click(screen.getByLabelText('Выйти из голосового чата'));
  fireEvent.click(screen.getByLabelText('Войти в голосовой чат'));
  screen.getByText('silent');
  view.unmount();
  localStorage.clear();
});

function setupVoice() {
  Object.assign(window, { RTCPeerConnection: class {}, AudioContext: class {} });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => {} },
  });
}

test('radio binding rejects mute conflicts and persists assignment and clearing', () => {
  const toggle = mock(() => {});
  function Fixture() {
    const { talk } = useVoiceShortcut(false, toggle);
    return (
      <>
        <button onClick={() => talk.record(true)}>
          {talk.conflict ? 'conflict' : talk.label || 'none'}
        </button>
        <button onClick={talk.clear}>clear</button>
      </>
    );
  }
  const first = render(<Fixture />);
  fireEvent.click(screen.getByText('V'));
  fireEvent.keyDown(window, { code: 'KeyV', shiftKey: true });
  screen.getByText('conflict');
  fireEvent.keyDown(window, { code: 'KeyB', ctrlKey: true });
  first.unmount();
  const second = render(<Fixture />);
  screen.getByText('Ctrl + B');
  fireEvent.click(screen.getByText('clear'));
  second.unmount();
  const third = render(<Fixture />);
  screen.getByText('none');
  expect(toggle).not.toHaveBeenCalled();
  third.unmount();
  localStorage.clear();
});
