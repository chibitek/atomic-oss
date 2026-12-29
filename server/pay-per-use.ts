// Pay-per-use episodes (docs/chibitek/engine-tiers.md, "Pay-per-use
// notice"). Atomic moves a turn onto API keys by itself once every
// subscription that could serve its class is resting, signed out or
// unavailable; that is the one moment about engines and billing the person
// hears of. An episode starts with the first such turn and says so once
// (the app shows one notice, never a chat message), and ends when a turn
// finds a subscription free again. The person may pause pay-per-use until
// the soonest subscription is back: turns in that window stop with one plain
// line instead of spending, or choose local models (free) until then: turns
// run on a model this machine serves. Episodes survive a restart and are kept for
// Settings (DATA_DIR/pay-per-use.json, written atomically).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import type { PayPerUseEpisode } from "../shared/engine-tiers.ts";

export const PAY_PER_USE_FILE = "pay-per-use.json";
/** The Private Bot's own episodes (shared/personal-bot.ts), kept apart
 * from the company's: its personal keys are used only after the person
 * chooses "Keep going", and company episodes never cover it. */
export const PERSONAL_PAY_PER_USE_FILE = "pay-per-use-personal.json";
/** A pause with no known return time lasts this long. */
export const DEFAULT_PAUSE_MS = 30 * 60_000;
const HISTORY_LIMIT = 50;

interface PayPerUseFile {
  version: 1;
  episodes: PayPerUseEpisode[];
}

export class PayPerUseEpisodes {
  private readonly path: string;
  private readonly now: () => number;
  private readonly announce: (episode: PayPerUseEpisode) => void;
  /** Newest first; an open episode (no endedAt) is always the first. */
  private episodes: PayPerUseEpisode[] = [];

  private readonly scope: PayPerUseEpisode["scope"];

  constructor(dataDir: string, announce: (episode: PayPerUseEpisode) => void, now: () => number = () => Date.now(),
    options: { scope?: "personal" } = {}) {
    this.scope = options.scope;
    this.path = join(dataDir, options.scope === "personal" ? PERSONAL_PAY_PER_USE_FILE : PAY_PER_USE_FILE);
    this.announce = announce;
    this.now = now;
    this.load();
  }

  /** The episode in progress, if any. */
  current(): PayPerUseEpisode | undefined {
    const first = this.episodes[0];
    return first && first.endedAt === undefined ? { ...first } : undefined;
  }

  /** A turn is about to run on an API key because no subscription in its
   * class is free. The first such turn opens an episode and announces it;
   * later ones only move its expected end to the soonest known return.
   * `company`: the Private Bot needs a company key, not its own. */
  keyBandUsed(resumesAt: number | undefined, resumesLabel?: string, company = false): void {
    // The Private Bot is asked again for the other payer's key, and once a
    // pause it was answered with is over: the notice shows once per episode.
    const last = this.episodes[0];
    if (this.scope === "personal" && last && last.endedAt === undefined && (Boolean(last.company) !== company ||
        (last.keptGoingAt === undefined && last.pausedUntil !== undefined && last.pausedUntil <= this.now()))) this.end();
    const open = this.episodes[0]?.endedAt === undefined ? this.episodes[0] : undefined;
    if (open) {
      if (resumesAt !== undefined && resumesAt !== open.resumesAt) {
        open.resumesAt = resumesAt;
        if (resumesLabel) open.resumesLabel = resumesLabel;
        else delete open.resumesLabel;
        this.save();
      }
      return;
    }
    const now = this.now();
    const episode: PayPerUseEpisode = { id: `${this.scope === "personal" ? "ppu-personal" : "ppu"}-${now}`, startedAt: now,
      ...(resumesAt !== undefined ? { resumesAt } : {}),
      ...(resumesAt !== undefined && resumesLabel ? { resumesLabel } : {}), turns: 0, ...(this.scope ? { scope: this.scope } : {}), ...(company ? { company: true as const } : {}) };
    this.episodes.unshift(episode);
    this.episodes.length = Math.min(this.episodes.length, HISTORY_LIMIT);
    this.save();
    this.announce({ ...episode });
  }

  /** Count a turn that ran on the key band in the open episode. */
  countTurn(): void {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined) return;
    open.turns = (open.turns ?? 0) + 1;
    this.save();
  }

  /** A turn was placed on a subscription. Without the person's "Keep going"
   * the episode is over. With it the approval stands until a subscription
   * actually answers (subscriptionAnswered): a subscription that is picked
   * and fails again a minute later is not back, and ending the episode on
   * the pick threw the approval away within seconds of it being given. */
  subscriptionUsed(): void {
    if (this.episodes[0]?.keptGoingAt === undefined) this.end();
  }

  /** A subscription finished a turn: they are back, the episode is over. */
  subscriptionAnswered(): void {
    this.end();
  }

  private end(): void {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined) return;
    open.endedAt = this.now();
    if (open.pausedUntil !== undefined && open.pausedUntil > open.endedAt) open.pausedUntil = open.endedAt;
    if (open.localUntil !== undefined && open.localUntil > open.endedAt) open.localUntil = open.endedAt;
    this.save();
    this.announce({ ...open });
  }

  /** Stop key-band use until the soonest subscription is back (the episode's
   * expected end, or DEFAULT_PAUSE_MS when none is known). Undefined when no
   * episode is open. */
  pause(): PayPerUseEpisode | undefined {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined) return undefined;
    const now = this.now();
    open.pausedUntil = open.resumesAt !== undefined && open.resumesAt > now ? open.resumesAt : now + DEFAULT_PAUSE_MS;
    if (open.localUntil !== undefined && open.localUntil > now) open.localUntil = now;
    this.save();
    this.announce({ ...open });
    return { ...open };
  }

  /** Run turns on local models (free) instead of keys until the soonest
   * subscription is back (or DEFAULT_PAUSE_MS when none is known). Undefined
   * when no episode is open. Ends a pause. */
  useLocal(): PayPerUseEpisode | undefined {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined) return undefined;
    const now = this.now();
    open.localUntil = open.resumesAt !== undefined && open.resumesAt > now ? open.resumesAt : now + DEFAULT_PAUSE_MS;
    if (open.pausedUntil !== undefined && open.pausedUntil > now) open.pausedUntil = now;
    this.save();
    this.announce({ ...open });
    return { ...open };
  }

  /** The person chose "Keep going" on the notice. Undefined when no episode
   * is open. */
  keepGoing(): PayPerUseEpisode | undefined {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined) return undefined;
    open.keptGoingAt ??= this.now();
    this.save();
    return { ...open };
  }

  /** Allow pay-per-use again now: ends a pause or local mode. */
  resume(): void {
    const open = this.episodes[0];
    if (!open || open.endedAt !== undefined || (open.pausedUntil === undefined && open.localUntil === undefined)) return;
    const now = this.now();
    if (open.pausedUntil !== undefined && open.pausedUntil > now) open.pausedUntil = now;
    if (open.localUntil !== undefined && open.localUntil > now) open.localUntil = now;
    this.save();
    this.announce({ ...open });
  }

  /** Until when turns run on local models instead of keys; undefined when not. */
  localUntil(): number | undefined {
    const open = this.current();
    return open?.localUntil !== undefined && open.localUntil > this.now() ? open.localUntil : undefined;
  }

  /** Until when pay-per-use is paused; undefined when it is not. */
  pausedUntil(): number | undefined {
    const open = this.current();
    return open?.pausedUntil !== undefined && open.pausedUntil > this.now() ? open.pausedUntil : undefined;
  }

  history(): PayPerUseEpisode[] {
    return this.episodes.map((episode) => ({ ...episode }));
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Partial<PayPerUseFile>;
      this.episodes = (Array.isArray(raw.episodes) ? raw.episodes : []).filter(validEpisode).slice(0, HISTORY_LIMIT);
    } catch (error) {
      console.error(`pay-per-use: ignoring unreadable ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private save(): void {
    const file: PayPerUseFile = { version: 1, episodes: this.episodes };
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      // Bookkeeping must never fail the turn: the episode still holds in memory.
      console.error(`pay-per-use: could not save ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function validEpisode(value: unknown): value is PayPerUseEpisode {
  const episode = value as PayPerUseEpisode;
  return Boolean(episode) && typeof episode.id === "string" && finite(episode.startedAt) &&
    [episode.resumesAt, episode.pausedUntil, episode.localUntil, episode.keptGoingAt, episode.endedAt, episode.turns].every((field) => field === undefined || finite(field)) &&
    (episode.resumesLabel === undefined || typeof episode.resumesLabel === "string") &&
    (episode.scope === undefined || episode.scope === "personal") && (episode.company === undefined || episode.company === true);
}
