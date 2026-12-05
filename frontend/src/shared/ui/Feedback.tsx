import type { ReactNode } from 'react';
import InformationIcon from '@mingcute/react/core-regular/information';
import WarningIcon from '@mingcute/react/core-regular/warning';
import { IconButton } from './IconButton';
import { CheckIcon, CloseIcon } from './Icons';
import { Spinner } from './Spinner';

const tones = {
  info: {
    icon: InformationIcon,
    color: 'var(--theme-accent-text)',
    surface: 'border-context-border',
  },
  success: {
    icon: CheckIcon,
    color: 'var(--theme-success)',
    surface: 'border-success/35',
  },
  error: {
    icon: WarningIcon,
    color: 'var(--theme-error)',
    surface: 'border-error/40',
  },
};

type FeedbackProps = {
  children: ReactNode;
  id?: string;
  tone?: keyof typeof tones;
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  compact?: boolean;
  loading?: boolean;
};

export function Feedback({
  children,
  id,
  tone = 'info',
  actions,
  onDismiss,
  className = '',
  compact = false,
  loading = false,
}: FeedbackProps) {
  const { icon: Icon, color, surface } = tones[tone];

  return (
    <div
      className={`flex min-w-0 items-start gap-2 rounded-control border bg-surface-elevated ${surface} ${compact ? 'px-2.5 py-2' : 'px-3 py-2.5 sm:px-4 wide:py-3'} ${className}`}
    >
      <div
        className={`flex min-w-0 flex-1 flex-wrap items-center gap-y-2 self-center [--feedback-indent:calc(1.25em+var(--spacing)*2)] ${compact ? 'text-xs' : 'text-caption'}`}
      >
        <div
          id={id}
          role={tone === 'error' ? 'alert' : 'status'}
          className={`flex min-w-0 items-center gap-2 text-text-primary ${actions ? 'flex-[1_1_min(100%,16ch)]' : 'w-full'} ${compact ? 'justify-center' : ''}`}
        >
          {loading ? (
            <Spinner size="small" aria-hidden="true" aria-live="off" className="shrink-0" />
          ) : (
            <Icon aria-hidden="true" color={color} className="size-[1.25em] shrink-0" />
          )}
          <span className="min-w-0 text-pretty wrap-anywhere">{children}</span>
        </div>
        {actions && (
          <div className="ml-(--feedback-indent) flex min-w-0 max-w-[calc(100%-var(--feedback-indent))] flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {onDismiss && (
        <IconButton
          variant="ghost"
          size="small"
          aria-label="Закрыть сообщение"
          className="shrink-0"
          onClick={onDismiss}
        >
          <CloseIcon className="size-4" aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}
