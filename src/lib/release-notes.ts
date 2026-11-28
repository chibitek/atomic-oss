// What each release changed, as people who use Atomic would describe it.
// The "What's new" window shows every entry newer than the version this
// computer last opened, newest first. Add an entry to release-notes.json
// with every release.

import notes from "./release-notes.json";

export interface ReleaseNotes {
  version: string;
  added?: string[];
  improved?: string[];
  fixed?: string[];
}

// The entries live in release-notes.json: data, newest first.
export const RELEASE_NOTES: ReleaseNotes[] = notes;

/** Numeric dotted-version comparison; non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) => value.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The entries to show after moving from `lastSeen` to `current`, newest first. */
export function notesSince(lastSeen: string, current: string, notes: readonly ReleaseNotes[] = RELEASE_NOTES): ReleaseNotes[] {
  return notes
    .filter((entry) => compareVersions(entry.version, lastSeen) > 0 && compareVersions(entry.version, current) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}
