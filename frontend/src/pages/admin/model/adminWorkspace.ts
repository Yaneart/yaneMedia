import { accountQueryKey } from '@/entities/auth';

export const adminQueryKey = (accountKey: string) =>
  [...accountQueryKey, accountKey, 'admin'] as const;
export const adminTabs = ['reports', 'requests', 'hidden', 'users', 'history', 'ads'] as const;
export const getAdminTab = (requested: string | null) =>
  adminTabs.find((tab) => tab === requested) ?? 'reports';

export const workspaceClass = 'admin-workspace profile-page-layout mx-auto space-y-5 sm:space-y-7';
export const workspaceHeaderClass =
  'flex flex-wrap items-center justify-between gap-3 border-b border-context-border pb-4 sm:pb-6';
export const workspaceGridClass =
  'grid min-w-0 gap-4 lg:grid-cols-[minmax(13rem,0.25fr)_minmax(0,1fr)] lg:items-start lg:gap-6';
export const workspaceNavClass =
  'grid grid-cols-2 gap-1.5 rounded-card border border-context-border bg-surface p-2 sm:grid-cols-3 lg:grid-cols-1 lg:p-3';

export const sectionHeadingClass = 'text-xl font-bold tracking-tight text-text-primary sm:text-2xl';
export const adminLinkFocusClass =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action';

export const panelClass =
  'min-w-0 space-y-4 rounded-card border border-context-border/80 bg-surface p-3 sm:p-5 wide:p-6';
