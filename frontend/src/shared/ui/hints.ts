// One top-layer hint for the app, including portals, modal dialogs and fullscreen.
export function installHints() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const hint = document.createElement('div');
  hint.className = 'app-hint';
  hint.popover = 'manual';
  hint.setAttribute('aria-hidden', 'true');
  let anchor: HTMLElement | null = null;
  let timer: number | undefined;

  function hide() {
    if (!anchor) return;
    window.clearTimeout(timer);
    anchor = null;
    hint.remove();
  }

  function show(event: PointerEvent | FocusEvent) {
    if (!(event.target instanceof Element)) return;
    if (event.type === 'focusin' && !event.target.matches(':focus-visible')) return;
    if ('pointerType' in event && event.pointerType === 'touch') return;
    const next = event.target.closest<HTMLElement>('[data-hint]');
    if (next === anchor) return;
    hide();
    if (!next?.dataset.hint) return;
    anchor = next;
    // Skip layout for brief pointer crossings and clicks. Keyboard focus is immediate.
    if (event.type === 'pointerover') timer = window.setTimeout(() => reveal(next), 120);
    else reveal(next);
  }

  function reveal(next: HTMLElement) {
    if (!next.isConnected || !next.dataset.hint) return hide();
    hint.textContent = next.dataset.hint;
    (next.closest('dialog[open]') ?? document.fullscreenElement ?? document.body).append(hint);
    hint.showPopover?.();

    const rect = next.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const x = rect.left + (rect.width - hint.offsetWidth) / 2;
    const below = rect.bottom + 10;
    const above = rect.top - hint.offsetHeight - 10;
    const preferAbove = next.closest('.reaction-bar') || below + hint.offsetHeight > height - 8;
    hint.style.left = Math.max(8, Math.min(x, width - hint.offsetWidth - 8)) + 'px';
    const y = preferAbove && above >= 8 ? above : below;
    hint.style.top = Math.max(8, Math.min(y, height - hint.offsetHeight - 8)) + 'px';
  }

  document.addEventListener('pointerover', show, options);
  document.addEventListener(
    'pointerout',
    (event) => {
      if (!(event.relatedTarget instanceof Node && anchor?.contains(event.relatedTarget))) hide();
    },
    options,
  );
  document.addEventListener('focusin', show, options);
  for (const type of ['focusout', 'pointerdown', 'keydown', 'scroll', 'fullscreenchange']) {
    document.addEventListener(type, hide, options);
  }
  window.addEventListener('blur', hide, options);
  window.addEventListener('resize', hide, options);
  return () => {
    controller.abort();
    hide();
  };
}
