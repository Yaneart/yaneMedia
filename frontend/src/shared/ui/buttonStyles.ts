export const variantClasses = {
  primary: 'bg-action text-action-text hover:opacity-90',
  secondary:
    'border border-border bg-control text-text-primary hover:border-text-secondary hover:bg-control-hover',
  ghost: 'bg-transparent text-text-secondary hover:bg-interactive-hover hover:text-text-primary',
  bare: '',
  subtle:
    'border border-text-primary/15 bg-text-primary/5 text-text-primary hover:border-text-primary/30 hover:bg-text-primary/10',
  text: 'text-text-secondary hover:text-text-primary',
  danger: 'text-text-secondary hover:text-error focus-visible:text-error',
};

const link =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-control text-sm font-semibold transition-colors duration-200 ease-out focus-visible:outline-2 focus-visible:outline-action motion-reduce:transition-none';

export const actionLink = {
  primary: `${link} px-4 ${variantClasses.primary}`,
  subtle: `${link} px-4 ${variantClasses.subtle}`,
  text: `${link} ${variantClasses.text}`,
};
