// The chat view's welcome: Chibi's mark, a greeting, "What's new" and a few
// tips, shown while there is no conversation yet. Pure, so it is tested
// without VS Code: the host supplies strings, release notes, the dismissed
// version, the platform and the random source, and gets an HTML string back.
// Every value is escaped; the webview only toggles it and wires the buttons.

import { chibiSvg, type ChibiBackground } from "../../shared/chibi-mark";
import { compareVersions, type ReleaseNotes } from "../../src/lib/release-notes";
import type { WelcomeStrings } from "./welcome-strings";

export interface WhatsNew {
  version: string;
  headline: string;
}

export interface WelcomeTip {
  id: string;
  /** Text with one "{0}", where `token` goes. */
  text: string;
  token: string;
  kind: "kbd" | "code";
}

export interface WelcomeModel {
  product: string;
  byline: string;
  markLabel: string;
  greeting: string;
  whatsNew?: WhatsNew & { title: string; open: string; dismiss: string };
  tipsTitle: string;
  tips: WelcomeTip[];
}

export const HEADLINE_MAX = 140;

/** One greeting, chosen by `random` (0 <= n < 1). */
export function pickGreeting(greetings: readonly string[], random: () => number = Math.random): string {
  if (!greetings.length) return "";
  const index = Math.floor(random() * greetings.length);
  return greetings[Math.min(greetings.length - 1, Math.max(0, index))]!;
}

/** The first sentence: up to the first . ! or ? followed by a space and a capital, digit or quote, or the end. */
export function firstSentence(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  const match = /^.+?[.!?](?=\s+["'“(A-Z0-9]|$)/.exec(trimmed);
  return match ? match[0] : trimmed;
}

/** Shortens to `max` characters on a word boundary, ending with an ellipsis. */
export function clip(text: string, max = HEADLINE_MAX): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  // The cut already ends a word when the next character is a space or punctuation.
  const space = /[\s,;:.!?)]/.test(text[room.length]!) ? room.length : room.lastIndexOf(" ");
  const cut = (space > max / 2 ? room.slice(0, space) : room).replace(/[\s,;:.(-]+$/, "");
  return `${cut}…`;
}

/** The newest release and the first sentence of its first item (added, then improved, then fixed). */
export function whatsNewHeadline(notes: readonly ReleaseNotes[], max = HEADLINE_MAX): WhatsNew | undefined {
  const latest = [...notes].sort((a, b) => compareVersions(b.version, a.version))[0];
  if (!latest) return undefined;
  const item = [latest.added, latest.improved, latest.fixed].map((list) => list?.find((text) => text.trim())).find(Boolean);
  if (!item) return undefined;
  return { version: latest.version, headline: clip(firstSentence(item), max) };
}

/** Shown until dismissed; a dismissal holds only until a newer version arrives. */
export function showWhatsNew(version: string, dismissed: string | undefined): boolean {
  return !dismissed || compareVersions(version, dismissed) > 0;
}

/** The tips. Dictation needs Atomic's macOS speech helper, so other platforms get Ask Chibi instead. */
export function welcomeTips(strings: WelcomeStrings, platform: string): WelcomeTip[] {
  const mac = platform === "darwin";
  return [
    { id: "bot", text: strings.tipBot, token: "/bot", kind: "kbd" },
    { id: "selection", text: strings.tipSelection, token: "Send Selection to Bot…", kind: "code" },
    mac
      ? { id: "dictate", text: strings.tipDictate, token: "Cmd+D", kind: "kbd" }
      : { id: "ask", text: strings.tipAskChibi, token: "Atomic: Ask Chibi…", kind: "code" },
    { id: "marketplace", text: strings.tipMarketplace, token: strings.marketplacePath, kind: "code" },
  ];
}

export interface WelcomeInput {
  strings: WelcomeStrings;
  notes: readonly ReleaseNotes[];
  dismissed?: string;
  platform: string;
  random?: () => number;
}

export function buildWelcome(input: WelcomeInput): WelcomeModel {
  const { strings } = input;
  const news = whatsNewHeadline(input.notes);
  return {
    product: strings.product,
    byline: strings.byline,
    markLabel: strings.markLabel,
    greeting: pickGreeting(strings.greetings, input.random),
    whatsNew: news && showWhatsNew(news.version, input.dismissed)
      ? { ...news, title: strings.whatsNewTitle(news.version), open: strings.whatsNewOpen, dismiss: strings.dismiss }
      : undefined,
    tipsTitle: strings.tipsTitle,
    tips: welcomeTips(strings, input.platform),
  };
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

const CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const SPARK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4Z" fill="currentColor"/></svg>';

function tipHtml(tip: WelcomeTip): string {
  const at = tip.text.indexOf("{0}");
  const token = `<${tip.kind}>${escapeHtml(tip.token)}</${tip.kind}>`;
  const body = at < 0 ? escapeHtml(tip.text) : `${escapeHtml(tip.text.slice(0, at))}${token}${escapeHtml(tip.text.slice(at + 3))}`;
  return `<li class="welcome-tip" data-tip="${escapeHtml(tip.id)}"><span class="welcome-tip-dot" aria-hidden="true"></span><span>${body}</span></li>`;
}

/** Chibi for one background, or both (the stylesheet shows the one matching VS Code's theme). */
function markHtml(label: string, background: ChibiBackground | "auto"): string {
  const variants: ChibiBackground[] = background === "auto" ? ["dark", "light"] : [background];
  return variants.map((variant) => `<span class="welcome-mark-${variant}">${chibiSvg({ scale: 5, background: variant, title: label })}</span>`).join("");
}

/** The welcome section. `background` "auto" (the default) carries both marks for live theme switches. */
export function renderWelcome(model: WelcomeModel, background: ChibiBackground | "auto" = "auto"): string {
  const news = model.whatsNew;
  const whatsNew = news
    ? `<div id="whats-new" class="whats-new" role="note" aria-labelledby="whats-new-title" data-version="${escapeHtml(news.version)}">`
      + `<div class="whats-new-head"><span class="whats-new-spark">${SPARK}</span><strong id="whats-new-title">${escapeHtml(news.title)}</strong>`
      + `<button type="button" class="icon-button whats-new-dismiss" data-welcome="dismiss" aria-label="${escapeHtml(news.dismiss)}" title="${escapeHtml(news.dismiss)}">${CLOSE}</button></div>`
      + `<p class="whats-new-text">${escapeHtml(news.headline)}</p>`
      + `<button type="button" class="link-button whats-new-open" data-welcome="open">${escapeHtml(news.open)}</button>`
      + `</div>`
    : "";
  return `<section id="welcome" class="welcome" aria-labelledby="welcome-greeting" hidden>`
    + `<div class="welcome-hero"><div class="welcome-mark">${markHtml(model.markLabel, background)}</div>`
    + `<div class="welcome-brand"><span class="welcome-product">${escapeHtml(model.product)}</span><span class="welcome-byline">${escapeHtml(model.byline)}</span></div></div>`
    + `<p id="welcome-greeting" class="welcome-greeting">${escapeHtml(model.greeting)}</p>`
    + whatsNew
    + `<h2 class="welcome-tips-title">${escapeHtml(model.tipsTitle)}</h2>`
    + `<ul class="welcome-tips" role="list">${model.tips.map(tipHtml).join("")}</ul>`
    + `</section>`;
}
