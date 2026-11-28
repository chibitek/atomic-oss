// Every string on the welcome screen. The English text is the vscode.l10n key
// (l10n/bundle.l10n.*.json); the host passes vscode.l10n.t and tests pass
// `english`. "Atomic", "Chibi" and "Chibitek" are names and never translated,
// so they go in as arguments. A tip keeps its "{0}" token for the renderer,
// which wraps the command, key or menu path in <kbd> or <code>.

export type Translate = (message: string, ...args: string[]) => string;

/** No translation: fills {0}, {1}… like vscode.l10n.t does for English. */
export const english: Translate = (message, ...args) =>
  message.replace(/\{(\d+)\}/g, (match, index: string) => args[Number(index)] ?? match);

export interface WelcomeStrings {
  /** The product name beside the mark; never translated. */
  product: string;
  byline: string;
  markLabel: string;
  greetings: string[];
  whatsNewTitle(version: string): string;
  whatsNewOpen: string;
  dismiss: string;
  tipsTitle: string;
  tipBot: string;
  tipSelection: string;
  tipDictate: string;
  tipAskChibi: string;
  tipMarketplace: string;
  marketplacePath: string;
}

/** Keeps "{0}" in a tip so the renderer can put markup there. */
const KEEP = "{0}";

export function welcomeStrings(t: Translate): WelcomeStrings {
  return {
    product: "Atomic",
    byline: t("by {0}", "Chibitek"),
    markLabel: t("{0}, your Chief of Staff", "Chibi"),
    greetings: [
      t("Ready when you are. What are we building today?"),
      t("Good to see you. Where should we start?"),
      t("The whole team is here. What's first?"),
      t("Big idea or small fix, I'm all ears."),
      t("Bring me the problem. We'll figure it out together."),
      t("Let's make today a productive one. What's on your mind?"),
      t("Point me at the code and tell me the goal."),
    ],
    whatsNewTitle: (version) => t("What's new in {0} {1}", "Atomic", version),
    whatsNewOpen: t("See it in {0}", "Atomic"),
    dismiss: t("Dismiss"),
    tipsTitle: t("Quick tips"),
    tipBot: t("Type {0} or click the bot's name under the chat box to switch who you're talking to.", KEEP),
    tipSelection: t("Select code, right-click, and choose {0} to share it with your team.", KEEP),
    tipDictate: t("Press {0} in the chat box to dictate instead of typing.", KEEP),
    tipAskChibi: t("Run {0} from the Command Palette to ask from anywhere.", KEEP),
    tipMarketplace: t("In {0}: {1} connects your apps, like Gmail, Slack and QuickBooks.", "Atomic", KEEP),
    marketplacePath: t("Settings > Marketplace"),
  };
}
