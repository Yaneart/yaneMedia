export const SPONSOR_FRAMES = ['gold', 'aurora', 'ruby', 'neon'] as const;
export type SponsorFrame = (typeof SPONSOR_FRAMES)[number];

export function isSponsor(
  user: { sponsorSince?: Date | null; sponsorUntil?: Date | null },
  now = new Date(),
): boolean {
  return Boolean(user.sponsorSince && (!user.sponsorUntil || user.sponsorUntil > now));
}
