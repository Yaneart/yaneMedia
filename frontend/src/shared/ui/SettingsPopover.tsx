import { Button } from './Button';
import { Popover, type PopoverProps } from './Popover';

export function SettingsPopover(props: PopoverProps) {
  return (
    <Popover
      {...props}
      restoreFocusOnClose
      panelClassName="motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 starting:translate-y-1 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain w-84 max-w-[calc(100vw-2rem)] rounded-overlay border border-context-border bg-popover p-4 text-sm shadow-overlay"
    />
  );
}

type SwitchProps = {
  children: string;
  checked: boolean;
  pending?: boolean;
  onToggle: () => void;
};

export function SettingsSwitch({ children, checked, pending, onToggle }: SwitchProps) {
  return (
    <Button
      role="switch"
      aria-checked={checked}
      size="custom"
      variant="bare"
      className="min-h-9 w-full justify-between! font-medium! text-left aria-disabled:cursor-wait"
      aria-disabled={pending}
      onClick={pending ? undefined : onToggle}
    >
      {children}
      <span
        className={
          'flex w-10 shrink-0 rounded-full p-1 motion-safe:transition-colors ' +
          (checked ? 'bg-watermark' : 'bg-text-secondary/40')
        }
      >
        <span
          className={
            'size-4 rounded-full bg-white shadow-sm motion-safe:transition-transform ' +
            (checked ? 'translate-x-4' : '')
          }
        />
      </span>
    </Button>
  );
}
