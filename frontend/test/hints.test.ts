import { afterAll, afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { installHints } from '../src/shared/ui/hints';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => document.body.replaceChildren());

test('delegated hints follow nested icons, close on Escape and ignore touch', async () => {
  const dispose = installHints();
  try {
    const button = document.createElement('button');
    button.dataset.hint = 'Уведомления';
    const icon = document.createElement('span');
    button.append(icon);
    document.body.append(button);
    const hover = (pointerType: string) =>
      icon.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }));
    const hint = () => document.querySelector('.app-hint');
    hover('touch');
    expect(hint()).toBeNull();
    hover('mouse');
    expect(hint()).toBeNull();
    await Bun.sleep(150);
    expect(hint()?.textContent).toBe('Уведомления');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(hint()).toBeNull();
    hover('mouse');
    icon.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    await Bun.sleep(150);
    expect(hint()).toBeNull();
  } finally {
    dispose();
  }
});
