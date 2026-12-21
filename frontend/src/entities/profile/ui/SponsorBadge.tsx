import { YaneMark } from '@/shared';

export function SponsorBadge() {
  return (
    <span
      role="img"
      aria-label="Спонсор"
      data-hint="Спонсор"
      className="inline-flex text-accent-text"
    >
      <YaneMark className="size-8 transition-colors duration-200 group-hover:text-text-primary group-aria-expanded:text-text-primary motion-reduce:transition-none wide:size-10" />
    </span>
  );
}
