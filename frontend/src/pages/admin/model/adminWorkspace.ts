import { accountQueryKey } from '@/entities/auth';

export const adminQueryKey = (accountKey: string) =>
  [...accountQueryKey, accountKey, 'admin'] as const;
export const sectionHeadingClass = 'text-lg font-semibold text-text-primary sm:text-xl';
export const adminLinkFocusClass =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action';

export const panelClass =
  'min-w-0 space-y-4 rounded-card border border-context-border/80 bg-surface p-3 sm:p-5 wide:p-6';
