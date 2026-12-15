import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { Feedback } from './Feedback';

type ConfirmDialogProps = {
  title: string;
  children: ReactNode;
  fields?: ReactNode;
  confirmLabel: string;
  confirmVariant?: 'primary' | 'danger';
  cancelLabel?: string;
  pending?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  title,
  children,
  fields,
  confirmLabel,
  confirmVariant = 'danger',
  cancelLabel = 'Отмена',
  pending = false,
  error,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-card border border-border bg-popover p-5 text-text-primary shadow-overlay backdrop:bg-black/60 backdrop:backdrop-blur-xs sm:p-6 wide:max-w-[calc(var(--spacing)*128)]"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <header className="space-y-2">
        <h2 id={`${id}-title`} className="text-heading font-semibold">
          {title}
        </h2>
        <div id={`${id}-description`} className="text-caption wrap-anywhere text-text-secondary">
          {children}
        </div>
      </header>
      {fields}
      {error && (
        <Feedback tone="error" className="mt-3">
          {error}
        </Feedback>
      )}
      <footer className="mt-5 grid grid-cols-2 gap-2 border-t border-border pt-4">
        <Button
          ref={cancelRef}
          variant="secondary"
          size="custom"
          className="min-h-11 px-2.5 py-2 text-sm wrap-anywhere"
          disabled={pending}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
        <Button
          variant={confirmVariant === 'danger' ? 'bare' : 'primary'}
          size="custom"
          className={
            confirmVariant === 'danger'
              ? 'min-h-11 border border-error/40 bg-error/10 px-2.5 py-2 text-sm wrap-anywhere text-error hover:border-error/70 hover:bg-error/15'
              : 'min-h-11 px-2.5 py-2 text-sm wrap-anywhere'
          }
          disabled={pending}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </footer>
    </dialog>
  );
}
