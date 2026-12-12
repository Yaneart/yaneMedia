import { useState, type ReactNode } from 'react';
import { sponsorFrames, type SponsorFrame } from '../model/sponsorship';

export function AvatarFrame({ frame, children }: { frame?: SponsorFrame; children: ReactNode }) {
  const design = frame ? sponsorFrames[frame] : undefined;
  const isNeon = frame === 'neon';

  return (
    <div
      className={`relative isolate grid size-full rounded-full border border-context-border bg-surface ${design ? 'p-[clamp(3px,4.75%,7px)]' : 'p-[3px]'} ${isNeon ? 'overflow-hidden shadow-[0_0_9px_#5b61f466]' : design ? 'shadow-[inset_0_0_0_1px_#ffffff55,0_2px_5px_#0004]' : ''}`}
      style={design ? { backgroundImage: design.background, borderColor: design.edge } : undefined}
    >
      {isNeon && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full bg-[conic-gradient(from_30deg,transparent_0deg,#30faff70_46deg,#e6ffff_65deg,transparent_77deg,transparent_161deg,#ff42df88_206deg,#ffdcff_225deg,transparent_237deg)] motion-safe:animate-[profile-neon-sweep_9s_linear_infinite]"
        />
      )}
      <div
        className={`relative grid min-h-0 min-w-0 overflow-hidden rounded-full bg-surface ${design ? 'ring-1 ring-black/45' : ''}`}
      >
        {children}
      </div>
    </div>
  );
}

export function AvatarImage({
  url,
  initial,
  label,
}: {
  url: string | null;
  initial: string;
  label?: string;
}) {
  const [failed, setFailed] = useState(false);
  return url && !failed ? (
    <img
      src={url}
      alt={label ?? ''}
      className="size-full object-cover"
      onError={() => setFailed(true)}
    />
  ) : (
    <div
      role={label ? 'img' : undefined}
      aria-label={label}
      className="grid size-full place-items-center bg-watermark/15 font-semibold text-accent-text"
    >
      {initial}
    </div>
  );
}
