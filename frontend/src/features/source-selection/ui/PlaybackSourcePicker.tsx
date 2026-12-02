import type { MediaSourceOption } from '@/entities/media-source';
import { Button, DownIcon, Popover } from '@/shared';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import {
  getDirectProviderSources,
  getEmbedProviderSources,
  type PlaybackSourcePanel,
} from '../model/sourceSelection';

const labels = {
  automatic: 'Авто',
  source: '\u0418\u0441\u0442\u043e\u0447\u043d\u0438\u043a',
  chooseSource:
    '\u0412\u044b\u0431\u0440\u0430\u0442\u044c \u0438\u0441\u0442\u043e\u0447\u043d\u0438\u043a',
  players: '\u041f\u043b\u0435\u0435\u0440\u044b',
  direct: '\u041f\u0440\u044f\u043c\u043e\u0435 \u0432\u0438\u0434\u0435\u043e',
  loading:
    '\u0418\u0449\u0435\u043c \u0435\u0449\u0451 \u0432\u0430\u0440\u0438\u0430\u043d\u0442\u044b',
};

type PlaybackSourcePickerProps = {
  embedSources: readonly MediaSourceOption[];
  directSources: readonly MediaSourceOption[];
  selectedSource?: MediaSourceOption;
  onEmbedSelect: (sourceRef: string) => void;
  onDirectSelect: (provider: string) => void;
  openRequest?: { panel: PlaybackSourcePanel };
  torrentOpen?: boolean;
  onTorrentOpenChange?: (open: boolean) => void;
  torrentPanel?: (close: () => void) => ReactNode;
  align?: 'start' | 'end';
  isLoading?: boolean;
  isSelectingSource?: boolean;
};

const providerStyles: Record<string, string> = {
  'aderom-streaming': 'playback-source-slate',
  'veoveo-streaming': 'playback-source-indigo',
  'veoveo-embed': 'playback-source-blue',
  'videohub-streaming': 'playback-source-teal',
  'aniliberty-streaming': 'playback-source-pink',
  'collaps-streaming': 'playback-source-rose',
  'alloha-streaming': 'playback-source-emerald',
  'mirage-streaming': 'playback-source-violet',
  'kodik-streaming': 'playback-source-lime',
  'filmix-streaming': 'playback-source-orange',
};

const vpnEmbedProviders = new Set([
  'alloha-streaming',
  'mirage-streaming',
  'veoveo-embed',
  'collaps-streaming',
]);

function getProviderAccent(provider: string) {
  const providerStyle = providerStyles[provider];

  return providerStyle ? `playback-source-accent ${providerStyle}` : 'bg-text-secondary';
}

function getSourceButtonStyle(provider: string, selected: boolean) {
  const providerStyle = providerStyles[provider];
  const surface = providerStyle
    ? `playback-source-surface ${providerStyle}`
    : 'border-border bg-control hover:border-text-secondary/40 hover:bg-control-hover';

  return `${surface} ${selected && !providerStyle ? 'ring-1 ring-inset ring-white/30' : ''}`;
}

export function PlaybackSourcePicker({
  embedSources,
  directSources,
  selectedSource,
  onEmbedSelect,
  onDirectSelect,
  openRequest,
  torrentOpen = false,
  onTorrentOpenChange,
  torrentPanel,
  align = 'start',
  isLoading = false,
  isSelectingSource = false,
}: PlaybackSourcePickerProps) {
  const selectedLabel = isSelectingSource ? labels.automatic : selectedSource?.label;
  const embedProviders = getEmbedProviderSources(embedSources);
  const directProviders = getDirectProviderSources(directSources);
  const directSelected =
    selectedSource?.provider !== 'torrent' &&
    (selectedSource?.kind === 'hls' || selectedSource?.kind === 'mp4');
  const [popoverOpen, setPopoverOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusOnTriggerOpen = useRef(false);
  const focusedRequest = useRef<PlaybackSourcePickerProps['openRequest']>(undefined);
  const [activePanel, setActivePanel] = useState<PlaybackSourcePanel | 'torrent'>('direct');
  const visiblePanel = activePanel;

  useLayoutEffect(() => {
    if (!popoverOpen) return;
    const panel = contentRef.current?.closest<HTMLElement>('.playback-source-popover');
    if (panel) panel.scrollTop = 0;

    const pendingRequest = openRequest && focusedRequest.current !== openRequest;
    if (!focusOnTriggerOpen.current && !pendingRequest) return;
    if (pendingRequest && openRequest.panel !== activePanel) return;

    const frame = requestAnimationFrame(() => {
      focusOnTriggerOpen.current = false;
      if (pendingRequest) focusedRequest.current = openRequest;
      const content = contentRef.current;
      const tab = content?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
      const firstSource = content?.querySelector<HTMLButtonElement>(
        'section button:not(:disabled)',
      );
      (tab ?? firstSource ?? content)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [popoverOpen, activePanel, openRequest]);

  useEffect(() => {
    if (!torrentOpen) return;
    setActivePanel('torrent');
    setPopoverOpen(true);
  }, [torrentOpen]);

  useEffect(() => {
    if (!openRequest) return;
    setActivePanel(openRequest.panel);
    setPopoverOpen(true);
  }, [openRequest]);

  return (
    <Popover
      open={popoverOpen}
      stablePosition
      restoreFocusOnClose
      gap={12}
      maxPanelHeight={560}
      keepMounted={!!torrentPanel}
      onOpenChange={(open) => {
        focusOnTriggerOpen.current = open;
        if (open) setActivePanel('direct');
        setPopoverOpen(open);
        onTorrentOpenChange?.(false);
      }}
      trigger={
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="shrink-0 text-caption text-text-secondary">{labels.source}</span>
          <span className="truncate font-medium text-text-primary">
            {selectedLabel ?? labels.chooseSource}
          </span>
          <DownIcon aria-hidden="true" className="ml-auto size-4 shrink-0 text-text-secondary" />
        </span>
      }
      triggerLabel={isSelectingSource ? labels.chooseSource : (selectedLabel ?? labels.source)}
      triggerVariant="secondary"
      triggerSize="custom"
      triggerClassName="min-h-10 w-full justify-between rounded-control border border-border bg-control px-3"
      className="w-full min-w-0"
      align={align}
      panelClassName={`playback-source-popover ${torrentPanel ? 'w-[min(36rem,calc(100vw-2rem))]' : 'w-[min(23rem,calc(100vw-2rem))]'} overflow-y-auto overscroll-contain rounded-overlay px-3 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}
    >
      {(close) => (
        <div ref={contentRef} tabIndex={-1}>
          {(torrentPanel || embedSources.length > 0) && (
            <div className="playback-source-header sticky top-0 z-20 -mx-3 mb-3 px-3 pb-3">
              <div
                role="tablist"
                aria-label={labels.source}
                className="playback-source-tabs flex gap-1 rounded-control p-1"
              >
                {(
                  ['players', 'direct', ...(torrentPanel ? ['torrent' as const] : [])] as const
                ).map((panel) => (
                  <Button
                    key={panel}
                    role="tab"
                    aria-selected={activePanel === panel}
                    tabIndex={activePanel === panel ? 0 : -1}
                    size="small"
                    variant="bare"
                    className="playback-source-tab min-h-9 min-w-0 flex-1 border px-2 text-xs"
                    onClick={() => {
                      setActivePanel(panel);
                      onTorrentOpenChange?.(panel === 'torrent');
                    }}
                    onKeyDown={(event) => {
                      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                      event.preventDefault();
                      const tabs = Array.from(
                        event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>(
                          '[role="tab"]',
                        ),
                      );
                      const index = tabs.indexOf(event.currentTarget);
                      const next =
                        event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? tabs.length - 1
                            : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) %
                              tabs.length;
                      tabs[next]?.focus({ preventScroll: true });
                      tabs[next]?.click();
                    }}
                  >
                    {panel === 'players'
                      ? labels.players
                      : panel === 'direct'
                        ? labels.direct
                        : 'Торренты'}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {isLoading && visiblePanel !== 'torrent' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 flex items-center gap-2 px-1 py-0.5 text-xs text-text-secondary"
            >
              <span className="size-3 shrink-0 animate-spin rounded-full border-2 border-border border-t-action motion-reduce:animate-none" />
              <span>{labels.loading}</span>
            </div>
          )}

          <div hidden={visiblePanel !== 'torrent'}>
            {torrentPanel?.(() => {
              close();
              onTorrentOpenChange?.(false);
            })}
          </div>
          {visiblePanel === 'players' ? (
            <section aria-label={labels.players} className="grid grid-cols-2 gap-2">
              {embedSources.length === 0 && (
                <p className="col-span-2 p-3 text-sm text-text-secondary">
                  Плееры пока не найдены.
                </p>
              )}
              {embedProviders.map((source) => (
                <Button
                  key={source.provider}
                  size="custom"
                  variant="bare"
                  className={`min-h-12 min-w-0 w-full justify-start rounded-control border px-3 text-left text-sm text-text-primary ${getSourceButtonStyle(source.provider, selectedSource?.kind === 'embed' && selectedSource.provider === source.provider)}`}
                  aria-pressed={
                    selectedSource?.kind === 'embed' && selectedSource.provider === source.provider
                  }
                  onClick={() => {
                    onEmbedSelect(source.sourceRef);
                    close();
                  }}
                >
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${getProviderAccent(source.provider)}`}
                  />
                  {vpnEmbedProviders.has(source.provider) ? (
                    <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5">
                      <span className="min-w-0 truncate">{source.label}</span>{' '}
                      <span className="shrink-0 rounded-pill border border-text-secondary/25 bg-control/70 px-1.5 text-[11px]/4 font-medium whitespace-nowrap text-text-secondary">
                        с VPN
                      </span>
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{source.label}</span>
                  )}
                </Button>
              ))}
            </section>
          ) : visiblePanel === 'direct' ? (
            <section aria-label={labels.direct} className="grid grid-cols-2 items-start gap-2">
              {directProviders.length === 0 && (
                <p className="col-span-2 p-3 text-sm text-text-secondary">
                  Прямые источники пока не найдены.
                </p>
              )}
              {directProviders.map(({ provider, label }) => (
                <Button
                  key={provider}
                  size="custom"
                  variant="bare"
                  className={`min-h-12 w-full justify-start rounded-control border px-3 py-2 text-left text-sm text-text-primary ${getSourceButtonStyle(provider, directSelected && selectedSource?.provider === provider)}`}
                  aria-pressed={directSelected && selectedSource?.provider === provider}
                  onClick={() => {
                    onDirectSelect(provider);
                    close();
                  }}
                >
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${getProviderAccent(provider)}`}
                  />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                </Button>
              ))}
            </section>
          ) : null}
        </div>
      )}
    </Popover>
  );
}
