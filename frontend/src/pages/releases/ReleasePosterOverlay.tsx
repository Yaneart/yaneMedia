import { CalendarIcon, HistoryIcon } from '@/shared';
import { formatReleaseDate } from './releasePresentation';

const labels = { upcoming: 'Скоро на экране', episode: 'Новая серия', premiere: 'Премьера' };

export function ReleasePosterOverlay({
  date,
  kind = 'upcoming',
}: {
  date?: string;
  kind?: keyof typeof labels;
}) {
  if (kind !== 'upcoming') {
    return (
      <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/95 px-3 py-3 text-xs leading-tight font-semibold text-white sm:px-4 sm:text-sm">
        <CalendarIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {labels[kind]}
      </span>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-end bg-linear-to-t from-black/95 via-black/45 to-black/20 p-4 text-white sm:p-5">
      <span className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.16em] text-white/65 uppercase wide:text-xs">
        <HistoryIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {labels[kind]}
      </span>
      <div className="text-lg leading-snug font-semibold tracking-tight sm:text-xl">
        {date ? <time dateTime={date}>{formatReleaseDate(date)}</time> : formatReleaseDate()}
      </div>
    </div>
  );
}
