// Which pay-per-use keys a Private Bot turn may spend, and how it asks
// (docs/chibitek/team-room-and-personal-bot.md, "Private Bot turns"). A yes
// to a personal key never covers a company one, or the reverse.
import { type EngineOwner, personalStopLine, personalTime } from "../shared/personal-bot.ts";
import type { PayPerUseEpisodes } from "./pay-per-use.ts";

interface PrivateBotKeyDeps {
  /** The Private Bot's own episodes. */
  personal: PayPerUseEpisodes;
  /** The company's, read when asked: they are created later at start. */
  company: () => PayPerUseEpisodes;
  /** The company's own rule for its keys on this thread. */
  companyBandPaused: (threadId: string) => boolean;
}

interface Placement {
  choice?: { band: string; candidate: { instanceId: string } };
  local?: boolean;
}

export function createPrivateBotKeys({ personal, company, companyBandPaused }: PrivateBotKeyDeps) {
  /** The person said yes to this payer's key on the Private Bot's notice. */
  const approved = (payer: EngineOwner): boolean => {
    const episode = personal.current();
    return episode?.keptGoingAt !== undefined && Boolean(episode.company) === (payer === "company") && personal.pausedUntil() === undefined;
  };
  return {
    /** Whether a turn on this thread may spend this payer's key: the notice's
     * yes, or for a company key the company's own approval. A pause of the
     * company's keys always wins. */
    allowed(payer: EngineOwner, threadId: string): boolean {
      if (payer === "personal") return approved("personal");
      return company().pausedUntil() === undefined &&
        (approved("company") || (company().localUntil() === undefined && !companyBandPaused(threadId)));
    },
    /** Ask for a company key on the notice, and the line the turn stops with. */
    askForCompanyKey(): string {
      const off = company().pausedUntil() ?? personal.pausedUntil() ?? personal.localUntil();
      if (off === undefined) personal.keyBandUsed(undefined, undefined, true);
      return personalStopLine({ keysPausedUntil: off, companyKeyWaiting: true }, personalTime);
    },
    /** Book a placement on the Private Bot's episode; a company engine counts
     * only while that episode is about a company key. */
    notePlacement({ choice, local }: Placement, owner: (instanceId: string) => EngineOwner): void {
      if (!choice || local || choice.band === "free" || (owner(choice.candidate.instanceId) !== "personal" && !personal.current()?.company)) return;
      if (choice.band === "subscription") personal.subscriptionUsed();
      else personal.countTurn();
    },
    /** A subscription finished a turn: its payer's episode is over. A company
     * one ends a company-key yes only when it answered the Private Bot. */
    subscriptionAnswered(payer: EngineOwner, privateBot: boolean): void {
      (payer === "personal" ? personal : company()).subscriptionAnswered();
      if (privateBot && personal.current()?.company) personal.subscriptionAnswered();
    },
  };
}
