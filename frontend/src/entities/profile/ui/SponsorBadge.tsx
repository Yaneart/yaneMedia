import { StarIcon } from '@/shared';
import { DownIcon } from '@/shared/ui/Icons';

export function SponsorBadge({ expandable = false }: { expandable?: boolean }) {
  return (
    <span className="inline-flex min-h-7 w-fit items-center gap-1.5 rounded-pill border border-[#d59b48] bg-linear-to-br from-[#fff0ba] via-[#f2cd7b] to-[#e1a34b] px-2.5 text-xs font-extrabold text-[#432909] shadow-sm">
      <StarIcon aria-hidden="true" color="currentColor" className="size-3.5 shrink-0" />
      Спонсор
      {expandable && (
        <DownIcon
          aria-hidden="true"
          color="currentColor"
          className="size-3.5 shrink-0 group-aria-expanded:rotate-180"
        />
      )}
    </span>
  );
}
