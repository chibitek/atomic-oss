// Show and tell, the app page's half (electron/show-and-tell.mjs, docs/chibitek/show-and-tell.md): which bot the popup
// talks to, and the open message box taking a capture when Atomic is in front.
import { useEffect, useRef } from "react";
import { useStore, type Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { syncDictationStrings } from "@/lib/system-dictation";
import { defaultLandingBot, landingChief } from "@/lib/default-bot";
import { appendComposerDraft, appendDraftAttachments, changeDraftAttachmentPending } from "@/lib/drafts";
import { createComposerImageUploader } from "@/lib/composer-image-upload";
import { pointedAttachment } from "@/lib/composer-attachments";
import type { LocaleKey } from "@/locales";

export interface ShowAndTellState {
  support: "ok" | "platform" | "remote" | "not-built";
  enabled: boolean;
  /** Hear the person while they draw. */
  listen: boolean;
  /** The bar beside highlighted words and pictures in Safari and Chrome. */
  bar: boolean;
  /** Sites the bar stays away from. */
  hiddenSites: string[];
  /** HIPAA mode keeps the screen on this Mac. */
  hipaa: boolean;
  accessibility: boolean;
  screenRecording: boolean;
  /** null: macOS has not been asked since Atomic started. */
  microphone: boolean | null;
}

export interface PointCapture {
  id: number;
  label: string;
  /** The block a bot is handed; `plain` is the same without a picture. */
  text: string;
  plain: string;
  bytes: Uint8Array<ArrayBuffer> | null;
  /** Why there is no picture, when Atomic kept it back. */
  note: string | null;
}

export type ShowAndTellEvent =
  | { kind: "offer"; id: number }
  | ({ kind: "capture" } & PointCapture)
  | { kind: "words"; id: number; text: string }
  | { kind: "open"; botId: string; threadId: string | null }
  | { kind: "state"; state: ShowAndTellState };

export interface ShowAndTellContext {
  bot: { id: string; name: string; images: boolean } | null;
  /** The Chief of Staff, whom the Ask bar talks to. */
  chibi: { id: string; name: string; images: boolean } | null;
  accent: string;
  dark: boolean;
  strings: Record<string, string>;
}

export interface ShowAndTellBridge {
  state(): Promise<ShowAndTellState>;
  set(patch: Partial<Pick<ShowAndTellState, "enabled" | "listen" | "bar" | "hiddenSites">>): Promise<ShowAndTellState>;
  requestPermission(kind: "accessibility" | "screen" | "microphone"): Promise<void>;
  setContext(context: ShowAndTellContext): Promise<void>;
  refresh(): Promise<ShowAndTellState>;
  taken(id: number, taken: boolean): Promise<void>;
  opened(): Promise<{ botId: string; threadId: string | null } | null>;
  onEvent(cb: (event: ShowAndTellEvent) => void): () => void;
}

const pointable = <B extends PointableBot>(bots: readonly B[]) => bots.filter((bot) => !bot.personal && !bot.hidden && !botKeepsScreenOut(bot));
type PointableBot = Pick<Bot, "id" | "name" | "personal" | "hidden">;
/** A bot in HIPAA mode is never handed a picture of the screen. */
export const botKeepsScreenOut = (bot: object | undefined): boolean => (bot as { hipaa?: unknown } | undefined)?.hipaa === true;

/** The popup's bot: the one on screen, else the Chief of Staff. The Private Bot is reached only through its own message
 * box, where a company document is asked about before it is sent. */
export function popupBot<B extends PointableBot>(bots: readonly B[], selectedId: string): B | undefined {
  const open = pointable(bots);
  return open.find((bot) => bot.id === selectedId) ?? defaultLandingBot(open);
}

/** The Ask bar's bot: always the Chief of Staff, whichever bot is on screen. */
export const askBarBot = <B extends PointableBot>(bots: readonly B[]): B | undefined => landingChief(pointable(bots));

const STRINGS = ["needsAccess", "allow", "ask", "send", "open", "close", "remove", "allowScreen", "sending", "thinking", "queued", "waiting", "failed", "noBot", "privateWindow", "listening",
  "barTranslate", "barExplain", "barMore", "barHide", "barOff", "explainPrompt", "explainPicturePrompt"] as const;
/** The app's language by its own name, for what Translate asks. */
function languageName(language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}
const popupStrings = (language: string, chibi: string) => ({
  ...Object.fromEntries(STRINGS.map((key) => [key, t(`showAndTell.popup.${key}` as LocaleKey, key === "barHide" ? { site: "{site}" } : undefined)])),
  barAsk: t("showAndTell.popup.barAsk", { name: chibi }),
  translatePrompt: t("showAndTell.popup.translatePrompt", { language: languageName(language) }),
});

export interface PointTaker {
  capture(capture: PointCapture): void;
  words(text: string): void;
}
/** The message boxes that can be seen; the newest one takes a capture. */
const boxes: Array<() => PointTaker | null> = [];

/** A message box that takes captures while it can be written in. */
export function usePointedComposer({ draftId, open, images, onError }: { draftId: string; open: boolean; images: boolean; onError: (message: string) => void }): void {
  const now = useRef({ draftId, open, images, onError });
  now.current = { draftId, open, images, onError };
  useEffect(() => {
    if (!window.ogb?.pointAndAsk) return;
    const box = () => {
      const { draftId: id, open: canTake, images: takesImages, onError: fail } = now.current;
      return canTake ? composerTaker(id, takesImages, fail) : null;
    };
    boxes.push(box);
    return () => { boxes.splice(boxes.indexOf(box), 1); };
  }, []);
}

/** Bound to the conversation the capture was offered to, whichever one is open when its picture is saved. */
export function composerTaker(draftId: string, images: boolean, onError: (message: string) => void): PointTaker {
  return {
    capture(capture) {
      if (capture.note) onError(capture.note);
      if (!capture.bytes || !images) {
        appendDraftAttachments(draftId, [pointedAttachment(capture.label, capture.plain)]);
        return;
      }
      changeDraftAttachmentPending(draftId, true);
      const file = new File([capture.bytes], "screen.jpg", { type: "image/jpeg" });
      void createComposerImageUploader(draftId)(file)
        .then(() => capture.text, (error: unknown) => {
          onError(error instanceof Error ? error.message : String(error));
          return capture.plain;
        })
        .then((text) => appendDraftAttachments(draftId, [pointedAttachment(capture.label, text)]))
        .finally(() => changeDraftAttachmentPending(draftId, false));
    },
    words: (text) => appendComposerDraft(draftId, text, " "),
  };
}

function hexAccent(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim();
  return /^#[0-9a-f]{6}$/i.test(value) ? value : "#1084fe";
}

/** Once, in the app's own window. `language`: the words the helpers show follow it. */
export function useShowAndTell(language: string): void {
  const { state, dispatch } = useStore();
  const covered = useRef(false);
  covered.current = state.appSettingsOpen || state.settingsOpen;
  const bot = popupBot(state.bots, state.selectedId);
  const chibi = askBarBot(state.bots);
  const seesImages = (of: Bot | undefined) => state.instances.find((instance) => instance.instanceId === of?.modelSelection.instanceId)?.capabilities?.images === true;
  const images = seesImages(bot), chibiImages = seesImages(chibi);

  // the system-wide dictation helper shows its lines in this language too
  useEffect(syncDictationStrings, [language]);

  useEffect(() => {
    const bridge = window.ogb?.pointAndAsk;
    if (!bridge) return;
    const tell = () => void bridge.setContext({
      bot: bot ? { id: bot.id, name: bot.name, images } : null,
      chibi: chibi ? { id: chibi.id, name: chibi.name, images: chibiImages } : null,
      accent: hexAccent(),
      dark: getComputedStyle(document.documentElement).colorScheme.includes("dark"),
      strings: popupStrings(language, chibi?.name ?? ""),
    }).catch(() => {});
    tell();
    // The language, skin and light or dark are attributes of the page.
    const watch = new MutationObserver(tell);
    watch.observe(document.documentElement, { attributes: true });
    return () => watch.disconnect();
  }, [bot?.id, bot?.name, images, chibi?.id, chibi?.name, chibiImages, language]);

  useEffect(() => {
    const bridge = window.ogb?.pointAndAsk;
    if (!bridge) return;
    const taking = new Map<number, PointTaker>();
    const open = (target: { botId: string; threadId: string | null } | null) => {
      if (target) dispatch({ type: "select", id: target.botId });
    };
    void bridge.opened().then(open).catch(() => {});
    return bridge.onEvent((event) => {
      if (event.kind === "offer") {
        const taker = covered.current ? null : boxes.at(-1)?.() ?? null;
        if (taker) taking.set(event.id, taker);
        for (const old of [...taking.keys()].slice(0, -8)) taking.delete(old);
        void bridge.taken(event.id, taker !== null).catch(() => {});
      } else if (event.kind === "capture") taking.get(event.id)?.capture(event);
      else if (event.kind === "words") taking.get(event.id)?.words(event.text);
      else if (event.kind === "open") {
        void bridge.opened().catch(() => {});
        open(event);
      }
    });
  }, [dispatch]);
}
