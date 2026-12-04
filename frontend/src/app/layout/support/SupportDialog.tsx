import { useId, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';
import { Button, CloseIcon, FavoriteFilledIcon, IconButton } from '@/shared';
import qr from './cloudtips-qr.svg';
import { rememberSupportShown } from './supportStorage';

const cloudTipsUrl = 'https://pay.cloudtips.ru/p/ab7e03da';

export type SupportSource = 'first-visit' | 'desktop' | 'mobile';

function isBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  );
}

function moveTo(element: HTMLElement, target: HTMLElement, bend = 0): Keyframe[] {
  const from = element.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const dx = to.left - from.left;
  const dy = to.top - from.top;
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const at = (progress: number, skew = 0) => ({
    transformOrigin: 'top left',
    transform: `translate(${dx * progress}px, ${dy * progress}px) skewX(${skew}deg) scale(${1 + (sx - 1) * progress}, ${1 + (sy - 1) * progress})`,
  });

  return [at(0), { ...at(0.55, bend), offset: 0.55 }, at(1)];
}

function animateSupport(
  dialog: HTMLDialogElement,
  card: HTMLButtonElement | null,
  direction: 'normal' | 'reverse',
) {
  if (!card || matchMedia('(prefers-reduced-motion: reduce)').matches) return [];
  const bounds = card.getBoundingClientRect();
  if (bounds.width === 0) return [];

  const panel = dialog.querySelector<HTMLElement>('section')!;
  if (panel.scrollHeight > panel.clientHeight) return [];

  if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
    card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  const background = dialog.querySelector<HTMLElement>('[data-support-surface]')!;
  const title = panel.querySelector('h2')!;
  const closeButton = panel.querySelector('header button')!;
  const image = panel.querySelector('img')!;
  const qrBackdrop = panel.querySelector<HTMLElement>('[data-support-qr-backdrop]')!;
  const copy = panel.querySelector<HTMLElement>('[data-support-copy]')!;
  const actions = panel.querySelector<HTMLElement>('[data-support-actions]')!;
  const flight = {
    duration: 480,
    direction,
    easing: 'cubic-bezier(.38, 0, .24, 1)',
    fill: 'both',
  } as const;
  const fade = [{ opacity: 1 }, { opacity: 0, offset: 0.42 }, { opacity: 0 }];
  const [full, shrinking, docked] = moveTo(background, card, -6);

  dialog.dataset.moving = 'true';
  const animations = [
    background.animate(
      [
        { ...full, opacity: 1 },
        { ...shrinking, opacity: 1 },
        { ...docked, opacity: 0 },
      ],
      flight,
    ),
    title.animate(moveTo(title, card.querySelector('span')!), flight),
    image.animate(moveTo(image, card.querySelector('img')!), flight),
    closeButton.animate(fade, flight),
    qrBackdrop.animate(fade, flight),
    copy.animate(fade, flight),
    actions.animate(fade, flight),
  ];
  if (direction === 'normal') {
    animations.push(
      card.animate([{ opacity: 0 }, { opacity: 0, offset: 0.9 }, { opacity: 1 }], {
        ...flight,
        easing: 'linear',
      }),
    );
  }
  return animations;
}

export function SupportDialog({
  source,
  cardRef,
  onClose,
}: {
  source: SupportSource | null;
  cardRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const pressedBackdrop = useRef(false);
  const cancelMotion = useRef<(() => void) | null>(null);
  const titleId = useId();
  const copyId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!source || !dialog) return;

    dialog.showModal();
    minimizeRef.current?.focus({ preventScroll: true });
    rememberSupportShown();

    if (source === 'desktop') {
      const animations = animateSupport(dialog, cardRef.current, 'reverse');
      const stop = () => {
        animations.forEach((animation) => animation.cancel());
        delete dialog.dataset.moving;
      };
      cancelMotion.current = stop;
      void animations[0]?.finished.then(stop, () => undefined);
    }

    return () => {
      cancelMotion.current?.();
      cancelMotion.current = null;
      delete dialog.dataset.closing;
      dialog.close();
    };
  }, [source, cardRef]);

  function minimize() {
    const dialog = dialogRef.current;
    if (!dialog?.open || dialog.dataset.closing) return;

    cancelMotion.current?.();
    const card = cardRef.current;
    const animations = animateSupport(dialog, card, 'normal');

    if (!animations.length) {
      dialog.close();
      return;
    }

    dialog.dataset.closing = 'true';
    cancelMotion.current = () => {
      animations.forEach((animation) => animation.cancel());
      delete dialog.dataset.moving;
    };
    void animations[0].finished.then(
      () => dialog.close(),
      () => undefined,
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={copyId}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.button === 0 && isBackdrop(event);
      }}
      onPointerCancel={() => {
        pressedBackdrop.current = false;
      }}
      onClick={(event) => {
        const dismiss = pressedBackdrop.current && isBackdrop(event);
        pressedBackdrop.current = false;
        if (dismiss) minimize();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          minimize();
        }
      }}
      onCancel={(event) => {
        if (event.cancelable) {
          event.preventDefault();
          minimize();
        }
      }}
      onClose={(event) => {
        if (event.currentTarget.open || !source) return;
        onClose();
        const card = cardRef.current;
        if (card?.getClientRects().length) card.focus();
      }}
      className="group m-auto w-[26rem] max-w-[calc(100%-2rem)] overflow-visible bg-transparent p-0 text-text-primary backdrop:bg-black/60 backdrop:transition-opacity backdrop:duration-[440ms] backdrop:ease-in-out data-[closing=true]:backdrop:opacity-0 motion-reduce:backdrop:transition-none lg:w-[42rem]"
    >
      <div
        data-support-surface
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-overlay border border-border bg-popover shadow-overlay"
      />
      <section className="relative grid max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto rounded-overlay p-5 [scrollbar-color:var(--color-text-secondary)_transparent] [scrollbar-width:thin] group-data-[moving=true]:overflow-visible sm:p-6 lg:px-10 lg:py-8">
        <header className="relative pr-12">
          <h2 id={titleId} className="w-fit text-xl font-bold lg:text-2xl">
            Поддержать проект
          </h2>
          <IconButton
            variant="ghost"
            aria-label="Свернуть окно поддержки"
            className="absolute top-1/2 right-0 -translate-y-1/2"
            onClick={minimize}
          >
            <CloseIcon aria-hidden="true" className="size-5" />
          </IconButton>
        </header>
        <div
          id={copyId}
          data-support-copy
          className="space-y-3 text-sm leading-relaxed text-pretty text-text-primary/85 lg:text-base"
        >
          <p>
            Я развиваю yaneMedia, чтобы было проще находить фильмы, сериалы и аниме и возвращаться к
            тому, что уже начали смотреть.
          </p>
          <p>
            Если вам нравится пользоваться сайтом, вы можете поддержать проект любой суммой. Ваши
            чаевые помогают мне оплачивать сервер, добавлять новые функции и улучшать то, что уже
            есть.
          </p>
        </div>
        <div className="relative grid justify-items-center lg:py-[clamp(0rem,calc(100dvh-38rem),1.25rem)]">
          <div
            data-support-qr-backdrop
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 hidden rounded-card border border-border bg-control/60 bg-[radial-gradient(ellipse_at_center,#4269f73d,transparent_72%)] lg:block"
          />
          <img
            src={qr}
            alt="QR-код для чаевых через CloudTips"
            width={304}
            height={304}
            className="relative size-[clamp(10rem,25dvh,12rem)] rounded-control lg:size-[clamp(8rem,calc(42dvh-4.5rem),19rem)]"
          />
        </div>
        <div data-support-actions className="grid justify-items-center gap-3 text-center lg:gap-4">
          <p className="text-sm font-medium text-text-secondary">
            Спасибо, что пользуетесь yaneMedia!
            <FavoriteFilledIcon
              aria-hidden="true"
              color="var(--theme-error)"
              className="ml-1.5 inline-block size-4"
            />
          </p>
          <div className="flex flex-wrap justify-center gap-2 lg:grid lg:w-full lg:grid-cols-[5fr_4fr] lg:gap-3">
            <a
              href={cloudTipsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center justify-center rounded-control bg-action px-4 text-sm font-semibold text-action-text hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action lg:min-h-14 lg:text-base"
            >
              Оставить чаевые
            </a>
            <Button
              ref={minimizeRef}
              variant="ghost"
              size="custom"
              className="min-h-11 px-3 text-sm lg:min-h-14 lg:border lg:border-border lg:bg-control lg:text-base lg:text-text-primary lg:hover:border-text-secondary lg:hover:bg-control-hover"
              onClick={minimize}
            >
              Свернуть
            </Button>
          </div>
        </div>
      </section>
    </dialog>
  );
}
