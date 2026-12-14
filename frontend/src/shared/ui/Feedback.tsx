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
  },
  success: {
    icon: CheckIcon,
    color: 'var(--theme-success)',
  },
  error: {
    icon: WarningIcon,
    color: 'var(--theme-error)',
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
  const { icon: Icon, color } = tones[tone];

  return (
    <div
      className={`flex min-w-0 items-center bg-surface-elevated ${compact ? 'gap-2 rounded-control px-2.5 py-2 text-xs' : 'gap-3 rounded-2xl px-4 py-3 text-caption'} ${className}`}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-2">
        <div
          id={id}
          role={tone === 'error' ? 'alert' : 'status'}
          className={`flex min-w-0 items-center font-medium text-text-primary ${compact ? 'gap-2' : 'gap-3'} ${actions ? 'flex-auto' : 'w-full'}`}
        >
          {loading ? (
            <Spinner size="small" aria-hidden="true" aria-live="off" className="shrink-0" />
          ) : (
            <Icon
              aria-hidden="true"
              color={color}
              className={`shrink-0 ${compact ? 'size-4' : 'size-5'}`}
            />
          )}
          <span className="min-w-0 text-pretty wrap-anywhere">{children}</span>
        </div>
        {actions && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>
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
