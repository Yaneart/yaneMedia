import { useId, useState } from 'react';
import { Button } from '@/shared';
import { CheckIcon } from '@/shared/ui/Icons';
import DownloadIcon from '@mingcute/react/core-regular/download';
import LinuxIcon from '@mingcute/react/core-regular/linux';
import TerminalIcon from '@mingcute/react/core-regular/terminal';
import WindowsIcon from '@mingcute/react/core-regular/windows';
import {
  companionDownload,
  companionInstallCommand,
  companionReleaseHistory,
  detectCompanionPlatform,
  type CompanionPlatform,
} from '../model/installation';

const platforms = [
  {
    value: 'windows',
    label: 'Windows',
    detail: 'Windows 10 или Windows 11',
    extension: '.exe',
    icon: WindowsIcon,
  },
  {
    value: 'debian',
    label: 'Debian / Ubuntu',
    detail: 'Debian 12 или Ubuntu 24.04',
    extension: '.deb',
    icon: LinuxIcon,
  },
  {
    value: 'arch',
    label: 'Arch Linux',
    detail: 'Пакет для установки через pacman',
    extension: '.pkg.tar.zst',
    icon: TerminalIcon,
  },
] as const;

function InstallCommand({ label, command }: { label: string; command: string }) {
  const [feedback, setFeedback] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setFeedback('Команда скопирована.');
    } catch {
      setFeedback('Выделите и скопируйте команду вручную.');
    }
  }

  return (
    <div className="grid gap-2 rounded-control border border-border bg-control p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold">{label}</p>
        <Button
          variant="secondary"
          size="small"
          aria-label={`Копировать команду «${label}»`}
          onClick={copy}
        >
          Копировать
        </Button>
      </div>
      <code className="block rounded-control bg-background/70 px-2.5 py-2 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">
        {command}
      </code>
      <p role="status" className="text-xs text-text-secondary empty:sr-only">
        {feedback}
      </p>
    </div>
  );
}

export function CompanionInstallation() {
  const group = useId();
  const heading = useId();
  const [platform, setPlatform] = useState<CompanionPlatform | ''>(() =>
    detectCompanionPlatform(navigator.userAgent),
  );
  const selected = platforms.find(({ value }) => value === platform);
  const download = companionDownload(platform);
  const releaseHistory = download && companionReleaseHistory(download);
  const shortOrigin =
    import.meta.env.VITE_COMPANION_SHORT_INSTALL === 'true' && location.protocol === 'https:'
      ? location.origin
      : undefined;
  const installCommand = companionInstallCommand(platform, download, shortOrigin);
  return (
    <section
      aria-labelledby={heading}
      className="grid min-w-0 gap-3 border-t border-context-border pt-4 max-[479px]:gap-2 max-[479px]:pt-3 sm:pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={heading} className="font-semibold">
          Установка
        </h3>
        <span className="rounded-full bg-watermark/10 px-2.5 py-1 text-xs font-medium text-text-secondary">
          64-битные системы
        </span>
      </div>
      <div
        role="radiogroup"
        aria-label="Операционная система"
        className="grid gap-2 min-[480px]:grid-cols-3"
      >
        {platforms.map(({ value, label, extension, icon: Icon }) => (
          <label
            key={value}
            className="relative flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-overlay border border-border bg-background/40 px-3 py-2 transition-colors hover:border-watermark/55 hover:bg-watermark/5 has-checked:border-watermark has-checked:bg-watermark/10 has-focus-visible:ring-2 has-focus-visible:ring-watermark motion-reduce:transition-none min-[480px]:flex-col min-[480px]:items-start min-[480px]:gap-1 min-[480px]:p-3"
          >
            <input
              className="sr-only"
              type="radio"
              name={group}
              value={value}
              checked={platform === value}
              onChange={() => setPlatform(value)}
            />
            <span className="flex shrink-0 items-center justify-between gap-1 text-accent-text min-[480px]:mb-1.5 min-[480px]:w-full">
              <Icon aria-hidden="true" className="size-5 shrink-0 min-[480px]:size-6" />
              {platform === value && (
                <CheckIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 max-[479px]:absolute max-[479px]:right-3"
                />
              )}
            </span>
            <span className="grow text-sm leading-tight font-semibold">{label}</span>
            <span aria-hidden="true" className="text-xs text-text-secondary max-[479px]:mr-6">
              {extension}
            </span>
          </label>
        ))}
      </div>
      {selected && (
        <div className="grid gap-2">
          <p className="text-xs text-text-secondary">{selected.detail}</p>
          {!download && (
            <p className="text-xs text-text-secondary">
              Скачивание установщика на этом сайте недоступно.
            </p>
          )}
          {download && (
            <a
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-control border border-watermark/50 bg-watermark/14 px-3 text-sm font-semibold text-accent-text transition-colors hover:bg-watermark/24 focus-visible:outline-2 focus-visible:outline-watermark motion-reduce:transition-none"
              href={download}
            >
              <DownloadIcon aria-hidden="true" className="size-4" />
              Скачать {selected.extension}
            </a>
          )}
          {installCommand && (
            <InstallCommand key={installCommand} label="Через терминал" command={installCommand} />
          )}
          {releaseHistory && (
            <a className="self-start text-xs text-accent-text underline" href={releaseHistory}>
              Все версии на GitHub
            </a>
          )}
        </div>
      )}
    </section>
  );
}
