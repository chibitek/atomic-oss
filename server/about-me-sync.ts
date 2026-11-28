// About me lives in up to three places: Atomic's profile (every bot, cloud
// runs too), PAW me/about-me.md (local bots and CLI tools) and the person's
// Nexus about_me (every AI signed in to Nexus). This keeps them the same:
// an empty side is filled, an edit on one side reaches the others, and two
// sides that disagree wait for the person to pick one in Settings > About me.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
import type { NexusToolClient } from "./nexus-memory/client.ts";
import { isPlaceholderText } from "./paw/fill.ts";

export const ABOUT_ME_SIDES = ["atomic", "paw", "nexus"] as const;
export type AboutMeSide = (typeof ABOUT_ME_SIDES)[number];
export type AboutMeTexts = Partial<Record<AboutMeSide, string>>;

const norm = (text: string) => text.replace(/\r\n?/g, "\n").trim();

/** One pass. `now` holds each reachable side's text (a side left out is
 * skipped and caught up later); `seen` is what each side held after the
 * last pass. A side whose text moved since then was edited, and a single
 * edit reaches every other side. Two different edits, or a side seen for
 * the first time that disagrees with the rest, are a conflict: nothing is
 * written. `legacy` (an ICM "Who I am") fills everything when all sides are
 * empty, and a profile still holding it counts as empty. A PAW template
 * placeholder ("(fill in)" scaffolding) also counts as empty: it is starter
 * text Atomic wrote itself, never the person's words. A profile the person
 * emptied in Settings since the last pass is a deliberate clear, and it
 * reaches the other sides the way an edit does. Only the profile clears: a
 * PAW file or Nexus read that comes back blank may be a missing folder or a
 * bad response, so it is refilled and never wipes the rest. */
export function reconcileAboutMe(now: AboutMeTexts, seen: AboutMeTexts, legacy = ""): { writes: AboutMeTexts; seen: AboutMeTexts; conflict: AboutMeSide[] } {
  const sides = ABOUT_ME_SIDES.filter((side) => now[side] !== undefined);
  const text = (side: AboutMeSide) => {
    const value = side === "atomic" && norm(legacy) && norm(now.atomic!) === norm(legacy) ? "" : norm(now[side]!);
    return isPlaceholderText(value) ? "" : value;
  };
  const filled = sides.filter((side) => text(side));
  const cleared = sides.filter((side) => side === "atomic" && !norm(now[side]!) && norm(seen[side] ?? ""));
  const edited = filled.filter((side) => text(side) !== norm(seen[side] ?? ""));
  const kept = filled.filter((side) => !edited.includes(side));
  const firstContact = edited.some((side) => seen[side] === undefined) && kept.some((side) => text(side) !== text(edited[0]!));
  if (new Set(edited.map(text)).size > 1 || firstContact || (cleared.length > 0 && edited.length > 0)) return { writes: {}, seen, conflict: filled };
  const source = edited[0] ?? kept[0];
  const target = cleared.length ? "" : source ? now[source]! : legacy;
  if (!norm(target) && !cleared.length) return { writes: {}, seen, conflict: [] };
  const writes: AboutMeTexts = {};
  for (const side of sides) if (norm(now[side]!) !== norm(target)) writes[side] = target;
  return { writes, seen: { ...seen, ...Object.fromEntries(sides.map((side) => [side, norm(target)])) }, conflict: [] };
}

/** The person's About me in Nexus (about_me_get / about_me_set). */
export function nexusAboutMe(client: NexusToolClient | null): { get(): Promise<string>; set(text: string): Promise<void> } | null {
  if (!client) return null;
  return {
    get: async () => {
      const body = await client.call("about_me_get", {});
      return typeof body.about_me === "string" ? body.about_me : "";
    },
    set: async (content) => { await client.call("about_me_set", { content }); },
  };
}

export interface AboutMeSyncDeps {
  dataDir: string;
  profile: { get(): string; set(text: string): void };
  /** Null when PAW is not set up. */
  paw: () => { get(): string; set(text: string): void } | null;
  /** Null when Nexus is not connected. */
  nexus: () => { get(): Promise<string>; set(text: string): Promise<void> } | null;
  legacy: () => string;
  /** About me in Atomic's profile changed: tell the app. */
  changed: () => void;
  now?: () => number;
}

/** How often a config read looks at Nexus again. */
const NEXUS_EVERY_MS = 5 * 60_000;

export class AboutMeSync {
  private readonly deps: AboutMeSyncDeps;
  private readonly path: string;
  private seen: AboutMeTexts;
  private conflicts: AboutMeTexts = {};
  private nexusAt = 0;
  private running: Promise<boolean> | null = null;

  constructor(deps: AboutMeSyncDeps) {
    this.deps = deps;
    this.path = join(deps.dataDir, "about-me-sync.json");
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, unknown>;
      this.seen = Object.fromEntries(ABOUT_ME_SIDES.filter((side) => typeof raw[side] === "string").map((side) => [side, raw[side]]));
    } catch {
      this.seen = {};
    }
  }

  /** The texts that disagree, by side, for Settings > About me. Empty when they agree. */
  conflict(): AboutMeTexts {
    return { ...this.conflicts };
  }

  /** Atomic and PAW now, then Nexus; the app hears each time About me changes. */
  sync(maxAgeMs?: number): void {
    if (this.local()) this.deps.changed();
    void this.all(maxAgeMs).then((changed) => changed && this.deps.changed());
  }

  /** Atomic and PAW, now. True when Atomic's About me changed. Never throws. */
  local(): boolean {
    const before = this.deps.profile.get();
    try {
      this.pass({ atomic: before, ...(this.deps.paw() ? { paw: this.deps.paw()!.get() } : {}) });
    } catch (error) {
      console.warn(`[about-me] could not sync with PAW: ${(error as Error).message}`);
    }
    return this.deps.profile.get() !== before;
  }

  /** Every side, Nexus included. A config read passes the default and looks
   * at Nexus at most every five minutes; a save passes 0. Never throws. */
  async all(maxAgeMs = NEXUS_EVERY_MS): Promise<boolean> {
    const clock = this.deps.now ?? Date.now;
    if (this.running) return this.running;
    if (!this.deps.nexus() || clock() - this.nexusAt < maxAgeMs) return this.local();
    this.nexusAt = clock();
    this.running = (async () => {
      const nexus = this.deps.nexus()!;
      const before = this.deps.profile.get();
      let text: string;
      try {
        text = await nexus.get();
      } catch (error) {
        console.warn(`[about-me] could not read Nexus: ${(error as Error).message}`);
        this.local();
        return this.deps.profile.get() !== before;
      }
      try {
        const write = this.pass({ atomic: before, ...(this.deps.paw() ? { paw: this.deps.paw()!.get() } : {}), nexus: text });
        if (write !== undefined) {
          await nexus.set(write);
          this.save({ ...this.seen, nexus: norm(write) });
        }
      } catch (error) {
        console.warn(`[about-me] could not sync with Nexus: ${(error as Error).message}`);
      }
      return this.deps.profile.get() !== before;
    })().finally(() => { this.running = null; });
    return this.running;
  }

  /** The person picked `side` in a conflict: its text goes everywhere.
   * False when `side` is not one of the texts that disagree. */
  async resolve(side: string): Promise<boolean> {
    const text = ABOUT_ME_SIDES.includes(side as AboutMeSide) ? this.conflicts[side as AboutMeSide] : undefined;
    if (text === undefined) return false;
    this.conflicts = {};
    const paw = this.deps.paw();
    if (norm(this.deps.profile.get()) !== norm(text)) this.deps.profile.set(text);
    if (paw && norm(paw.get()) !== norm(text)) paw.set(text);
    this.save({ ...this.seen, atomic: norm(text), ...(paw ? { paw: norm(text) } : {}) });
    const nexus = this.deps.nexus();
    if (nexus) {
      await nexus.set(text);
      this.save({ ...this.seen, nexus: norm(text) });
    }
    this.deps.changed();
    return true;
  }

  /** Writes Atomic and PAW; returns the text Nexus should get, if any. */
  private pass(now: AboutMeTexts): string | undefined {
    const result = reconcileAboutMe(now, this.seen, this.deps.legacy());
    // a pass that could not see Nexus keeps a Nexus conflict on screen
    this.conflicts = result.conflict.length || now.nexus !== undefined || !this.conflicts.nexus
      ? Object.fromEntries(result.conflict.map((side) => [side, now[side]!]))
      : this.conflicts;
    if (result.writes.paw !== undefined) this.deps.paw()?.set(result.writes.paw);
    if (result.writes.atomic !== undefined) this.deps.profile.set(result.writes.atomic);
    // Nexus counts as seen only once the write lands
    this.save(result.writes.nexus === undefined ? result.seen : { ...result.seen, nexus: this.seen.nexus });
    return result.writes.nexus;
  }

  private save(next: AboutMeTexts): void {
    if (JSON.stringify(next) === JSON.stringify(this.seen)) return;
    this.seen = next;
    try {
      writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      console.warn(`[about-me] could not save sync state: ${(error as Error).message}`);
    }
  }
}
