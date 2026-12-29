/** How long a pointer must rest before the app-drawn Tooltip (see
 * components/Tooltip) appears. Chromium's native `title` tooltip waits
 * roughly 1.5 s before it renders, which reads as "the description takes
 * too long to load"; a short deterministic delay answers hover quickly
 * without flashing on a passing cursor. */
export const TOOLTIP_SHOW_DELAY_MS = 350;
