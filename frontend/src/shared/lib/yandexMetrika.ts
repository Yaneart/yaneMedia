type MetrikaCommand = (id: number, method: string, ...args: unknown[]) => void;
type Metrika = MetrikaCommand & { a?: IArguments[]; l?: number };
type MetrikaWindow = Window & { ym?: Metrika };

const rawId: unknown = import.meta.env?.VITE_YANDEX_METRIKA_ID;
const counterId = typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : 0;
export const metrikaConfigured = counterId > 0 && Number.isSafeInteger(counterId);

const utmKeys = ['utm_source', 'utm_medium', 'utm_campaign'];

export function campaignFrom(search: string) {
  const params = new URLSearchParams(search);
  const campaign = new URLSearchParams();
  for (const key of utmKeys) {
    const value = params.get(key);
    if (value && /^[a-z\d_.-]{1,64}$/i.test(value)) campaign.set(key, value);
  }
  const query = campaign.toString();
  return query ? `?${query}` : '';
}

export function externalReferrer(referrer: string, origin: string) {
  try {
    const url = new URL(referrer);
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) return url.origin;
  } catch {
    // Direct visits have no referrer.
  }
  return '';
}

let command: MetrikaCommand | undefined;
let requested = false;
let active = false;
let page: string | null = null;
let lastHit: string | null = null;
let source: { campaign: string; referrer: string } | undefined;
let playbackStarted = false;

function sendPage() {
  if (!command || !page || page === lastHit || !source) return;
  const url = window.location.origin + page + source.campaign;
  const referrer = lastHit ?? (source.referrer || (document.referrer ? 'about:blank' : ''));
  if (!active) {
    // The current tag sends a pageview during init even when defer is set.
    command(counterId, 'init', {
      url,
      referrer,
      webvisor: false,
      clickmap: false,
      trackLinks: false,
      trackHash: false,
      accurateTrackBounce: false,
      disableYtm: true,
      ecommerce: false,
      sendTitle: false,
    });
    active = true;
  } else {
    command(counterId, 'hit', url, { referer: referrer });
  }

  lastHit = page;
  source = { campaign: '', referrer: '' };
  if (playbackStarted) command(counterId, 'reachGoal', 'playback_start');
}

export function syncMetrikaPage(path: string | null, campaign = '', referrer = '') {
  if (!metrikaConfigured) return;
  source ??= { campaign, referrer };
  if (path === page) return;
  page = path;
  playbackStarted = false;

  if (!path) {
    if (active) command?.(counterId, 'destruct');
    active = false;
    lastHit = null;
    return;
  }

  if (!requested) {
    requested = true;
    const metrikaWindow: MetrikaWindow = window;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://mc.yandex.ru/metrika/tag.js';
    script.referrerPolicy = 'no-referrer';
    metrikaWindow.ym ??= function () {
      (metrikaWindow.ym!.a ??= []).push(arguments);
    };
    metrikaWindow.ym.l ??= Date.now();
    script.onload = () => {
      command = metrikaWindow.ym;
      sendPage();
    };
    script.onerror = () => {
      requested = false;
      script.remove();
    };
    document.head.append(script);
  }
  sendPage();
}

export function reportPlaybackStart() {
  if (!page?.startsWith('/media/') || playbackStarted) return;
  if (window.location.pathname.replace(/\/+$/, '').toLowerCase() !== page) return;
  playbackStarted = true;
  if (lastHit === page) command?.(counterId, 'reachGoal', 'playback_start');
}
