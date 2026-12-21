import { CheckIcon } from '@/shared/ui/Icons';
import { isBackdropClick } from '@/shared/ui/isBackdropClick';
import { useEffect, useId, useRef } from 'react';
import {
  Feedback,
  Button,
  CloseIcon,
  IconButton,
  YaneMark,
  DeviceIcon,
  ExitIcon,
  actionLink,
} from '@/shared';
import LinkIcon from '@mingcute/react/core-regular/link-2';
import ExternalLinkIcon from '@mingcute/react/core-regular/external-link';
import type { CompanionConnection } from '../model/useCompanionConnection';
import { CompanionInstallation } from './CompanionInstallation';
import { MIN_COMPANION_VERSION } from '../api/companionClient';

export function CompanionDialog({
  connection,
  open,
  onClose,
}: {
  connection: CompanionConnection;
  open: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const titleId = useId();
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  const { state, connect, cancel, disconnect } = connection;
  const working = ['loading', 'connecting', 'pending', 'disconnecting'].includes(state.status);
  const showSetup = !working && state.status !== 'paired';
  const statusText = {
    idle: 'Подключите приложение для просмотра торрентов.',
    loading: 'Проверяем сохранённое подключение…',
    saved: 'Доступ сохранён в этом браузере',
    connecting: state.hasPairing ? 'Проверяем подключение…' : 'Подключаемся к помощнику…',
    pending: 'Подтвердите подключение',
    paired: 'Подключено',
    disconnecting: 'Отключаем…',
    error: 'Ошибка подключения',
  }[state.status];
  const close = () => {
    if (state.status === 'pending' || state.status === 'connecting') cancel();
    onClose();
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={close}
      onPointerDown={(event) => {
        pressedBackdrop.current = isBackdropClick(event);
      }}
      onClick={(event) => {
        const dismiss = pressedBackdrop.current && isBackdropClick(event);
        pressedBackdrop.current = false;
        if (dismiss) event.currentTarget.close();
      }}
      className="social-enter m-auto max-h-[calc(100dvh-2rem)] w-[34rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-card border border-context-border bg-popover text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-sm [scrollbar-width:thin]"
    >
      <header className="relative isolate flex items-center gap-3 overflow-hidden max-[479px]:py-3 bg-linear-to-br from-watermark/20 to-watermark/5 p-4 sm:gap-4 sm:p-6">
        <YaneMark
          aria-hidden="true"
          className="pointer-events-none absolute -right-4 -top-12 -z-10 size-56 rotate-[138deg] text-watermark/15"
        />
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl border border-context-border bg-popover/75 text-accent-text min-[440px]:size-14 max-[359px]:hidden">
          <DeviceIcon aria-hidden="true" className="size-6 min-[440px]:size-7" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-lg font-semibold sm:text-heading">
            yaneCompanion
          </h2>
          <p
            role="status"
            aria-atomic="true"
            className="mt-1 flex items-center gap-1.5 text-xs text-text-secondary wrap-anywhere sm:text-sm"
          >
            {state.status === 'paired' && (
              <CheckIcon className="size-4 shrink-0 text-success" aria-hidden="true" />
            )}
            {statusText}
            {state.helperVersion && ' · ' + state.helperVersion}
          </p>
        </div>
        <IconButton
          aria-label="Закрыть окно помощника"
          variant="subtle"
          size="small"
          className="shrink-0 self-start"
          onClick={close}
        >
          <CloseIcon className="size-5" />
        </IconButton>
      </header>
      <div className="grid gap-4 p-4 max-[479px]:gap-3 max-[479px]:py-3 sm:gap-5 sm:p-6">
        {state.status === 'pending' && (
          <div role="status" className="grid gap-3 text-sm">
            <p>
              Сверьте адрес сайта и код в окне yaneCompanion. Если они совпадают, подтвердите
              доступ.
            </p>
            <div className="rounded-overlay border border-context-border bg-watermark/5 p-4 text-center">
              <p className="select-all text-3xl font-bold tracking-[0.18em] tabular-nums wrap-anywhere">
                {state.code}
              </p>
              <p className="mt-2 break-all text-text-secondary">{location.origin}</p>
            </div>
          </div>
        )}
        {state.status === 'paired' && !state.playbackReady && !state.updateRequired && (
          <Feedback>Эта версия пока не поддерживает локальный просмотр.</Feedback>
        )}
        {state.message && <Feedback tone="error">{state.message}</Feedback>}
        {state.updateRequired && (
          <Feedback>
            Требуется версия {MIN_COMPANION_VERSION} или новее. Проверьте обновления в разделе
            «Поддержка» приложения или скачайте установщик.
          </Feedback>
        )}
        <div className="grid gap-2 min-[540px]:grid-flow-col min-[540px]:auto-cols-fr">
          {state.status !== 'pending' && (
            <Button disabled={working} aria-busy={working} onClick={() => void connect()}>
              {working ? (
                <span
                  aria-hidden="true"
                  className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
                />
              ) : (
                <LinkIcon aria-hidden="true" className="size-5 shrink-0" />
              )}
              {state.status === 'disconnecting'
                ? 'Отключаем…'
                : working
                  ? 'Проверяем…'
                  : state.hasPairing
                    ? 'Проверить подключение'
                    : 'Подключить'}
            </Button>
          )}
          {(state.status === 'pending' || state.status === 'connecting') && (
            <Button variant="secondary" onClick={close}>
              Отменить
            </Button>
          )}
          {!working && (
            <a className={actionLink.subtle} href="yanecompanion://open">
              <ExternalLinkIcon aria-hidden="true" className="size-4 shrink-0" />
              Открыть приложение
            </a>
          )}
        </div>
        {showSetup && <CompanionInstallation />}
      </div>
      {state.hasPairing && state.status !== 'connecting' && (
        <footer className="border-t border-context-border px-4 py-3 max-[479px]:py-1 sm:px-6">
          <Button
            variant="bare"
            className="w-full text-text-secondary hover:bg-error/10 hover:text-error focus-visible:text-error"
            disabled={working}
            onClick={() => void disconnect()}
          >
            <ExitIcon aria-hidden="true" className="size-5 shrink-0" />
            Отключить и отозвать доступ
          </Button>
        </footer>
      )}
    </dialog>
  );
}
