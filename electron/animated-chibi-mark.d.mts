export interface ChibiMarkRing { rotation: number; color: string; period: number; phase: number }
export const CHIBI_MARK_RINGS: ChibiMarkRing[];
export const ANIMATED_CHIBI_MARK_CSS: string;
export function wallClockDelays(now: number): number[];
export function animatedChibiMarkSvg(options: { size?: number; artHref: string; now?: number }): string;
