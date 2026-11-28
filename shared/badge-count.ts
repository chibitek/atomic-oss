/** One cap for every count that asks for the person's attention. A number
 * above this reads as a wall, so it is shown as "10+" (ADHD-friendly: the
 * exact figure is never worth the anxiety). Keep in step with
 * ios/Sources/CompanionCore/BadgeCount.swift. */
export const BADGE_CAP = 10;

/** "7", "10", then "10+" for anything above the cap. Never negative. */
export function badgeText(count: number, cap: number = BADGE_CAP): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return n > cap ? `${cap}+` : String(n);
}
