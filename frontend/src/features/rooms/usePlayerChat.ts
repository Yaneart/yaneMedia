import { useLayoutEffect, useState } from 'react';

type Targets = { control: HTMLElement; overlay: HTMLElement | null };

export function usePlayerChat(player: HTMLElement | null) {
  const [targets, setTargets] = useState<Targets | null>(null);
  useLayoutEffect(() => {
    if (!player) {
      setTargets(null);
      return;
    }
    const desktop = matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)');
    const sync = () => {
      const full = document.fullscreenElement === player;
      const theater = desktop.matches && player.hasAttribute('theater');
      setTargets(full || theater ? { control: player, overlay: full ? player : null } : null);
    };
    player.addEventListener('yp-theaterchange', sync);
    document.addEventListener('fullscreenchange', sync);
    desktop.addEventListener('change', sync);
    sync();
    return () => {
      player.removeEventListener('yp-theaterchange', sync);
      document.removeEventListener('fullscreenchange', sync);
      desktop.removeEventListener('change', sync);
    };
  }, [player]);
  return targets;
}
