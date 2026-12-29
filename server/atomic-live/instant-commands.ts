// Instant Atomic Live commands: short spoken or typed requests that map to one
// fixed keyboard or scroll action, run on This computer with no model call.
// "Scroll down", "next tab", "press cmd+t", "type hello" and "again" answer in
// milliseconds instead of a model round trip, and cost nothing. Spoken
// phrasing works too: lead-ins such as "all right", "okay" or "go ahead and"
// are dropped, so "All right, open up Calendar." is the instant "open Calendar".
//
// The idea of a no-model command grammar comes from Opensky
// (github.com/saadkamal/opensky, app/shortcuts.js and app/commands.js, MIT
// License); this grammar and its platform mapping are Atomic's own. See
// NOTICE. Anything this grammar does not recognise goes to the bot.

export type AtomicLiveModifier = "cmd" | "ctrl" | "shift" | "option";
export type ScrollDirection = "up" | "down" | "left" | "right";

export type AtomicLiveStep =
  | { type: "scroll"; direction: ScrollDirection; amount: number }
  | { type: "key"; key: string; modifiers: AtomicLiveModifier[] }
  | { type: "type"; text: string }
  /** Open an app and bring it to the front: launch + raise + wait for its window, no Spotlight typing. */
  | { type: "open-app"; app: string }
  | { type: "click"; x: number; y: number; button?: "left" | "right"; count?: 1 | 2 };

export interface InstantPlan {
  /** Stable command id, for the HUD and tests: "scroll", "next-tab", ... */
  id: string;
  /** What the HUD says it did, in plain words. */
  label: string;
  steps: AtomicLiveStep[];
}

export interface InstantContext {
  platform: string;
  /** The last instant plan, so "again" and "a little more" can repeat it. */
  last?: InstantPlan | null;
}

const MAX_TYPE_CHARS = 2_000;
const DEFAULT_SCROLL = 5;
const LITTLE_SCROLL = 2;
const BIG_SCROLL = 10;
const MAX_SCROLL = 20;
/** Keys Cua Driver accepts by name (server/remote-desktop.ts admits [a-z0-9]{1,12}). */
const KEY_NAME = /^[a-z0-9]{1,12}$/;

const KEY_ALIASES: Record<string, string> = {
  enter: "return", esc: "escape", "page up": "pageup", "page down": "pagedown", pgup: "pageup", pgdn: "pagedown",
  spacebar: "space", del: "delete", "back space": "backspace", "up arrow": "up", "down arrow": "down",
  "left arrow": "left", "right arrow": "right", "arrow up": "up", "arrow down": "down", "arrow left": "left", "arrow right": "right",
};
const MODIFIER_WORDS: Record<string, AtomicLiveModifier> = {
  cmd: "cmd", command: "cmd", meta: "cmd", ctrl: "ctrl", control: "ctrl", shift: "shift", option: "option", opt: "option", alt: "option",
};

const isMac = (platform: string) => platform === "darwin";
/** The platform's primary shortcut modifier: Command on a Mac, Control elsewhere. */
const primary = (platform: string): AtomicLiveModifier => (isMac(platform) ? "cmd" : "ctrl");

function key(key: string, ...modifiers: AtomicLiveModifier[]): AtomicLiveStep {
  return { type: "key", key, modifiers };
}

function plan(id: string, label: string, ...steps: AtomicLiveStep[]): InstantPlan {
  return { id, label, steps };
}

// Spoken lead-ins and fillers a person says before the command itself. Speech
// recognition writes them out ("All right, open up Calendar."), so they are
// dropped before matching. Order does not matter: they repeat until none is left.
const LEAD_INS = [
  "hey", "hi", "ok", "okay", "alright", "all right", "so", "well", "now", "and", "then", "also", "just",
  "please", "yeah", "um+", "uh+", "uhm", "erm?", "hmm+", "mm+", "ah", "oh", "actually",
  "go ahead and", "can you", "could you", "would you", "will you", "can we", "let's", "let us",
  "i want you to", "i need you to", "i'd like you to", "i would like you to",
  "atomic live", "atomic", "chibi",
];
const LEAD_IN = new RegExp("^(?:" + LEAD_INS.join("|") + ")(?=[\\s,.:;!?-]|$)[\\s,.:;!?-]*", "i");
const TRAILER = /(?:,?\s+(?:please|for me|thanks|thank you|right now|now))+$/i;
const MAX_LEAD_INS = 12;

/** Drop spoken lead-ins, keeping case: "All right, open up Calendar." → "open up Calendar.". */
export function stripLeadIns(text: string): string {
  let out = text.trim().replace(/\s+/g, " ").replace(/[\u2018\u2019]/g, "'");
  for (let i = 0; i < MAX_LEAD_INS; i++) {
    const next = out.replace(LEAD_IN, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Drop trailing punctuation and politeness, keeping case: "Calendar for me, please." → "Calendar". */
export function stripTrailers(text: string): string {
  let out = text.replace(/[\s.!?,;:]+$/g, "");
  for (let i = 0; i < MAX_LEAD_INS; i++) {
    const next = out.replace(TRAILER, "").replace(/[\s.!?,;:]+$/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Lowercase, strip spoken lead-ins, politeness and trailing punctuation: "Okay, please scroll down." → "scroll down". */
export function normalizeUtterance(text: string): string {
  return stripTrailers(stripLeadIns(text)).replace(/\s+/g, " ").toLowerCase();
}

function scrollAmount(word: string | undefined): number {
  if (!word) return DEFAULT_SCROLL;
  if (/^(?:a (?:little|bit|little bit|tad)|some|slightly)$/.test(word)) return LITTLE_SCROLL;
  if (/^(?:more|a lot|lots|way more)$/.test(word)) return BIG_SCROLL;
  const n = Number(word);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), MAX_SCROLL) : DEFAULT_SCROLL;
}

/** "cmd+shift+t", "control shift tab", "enter" → a key step, or null. */
export function parseChord(text: string): AtomicLiveStep | null {
  const cleaned = text.trim().toLowerCase().replace(/^the\s+/, "").replace(/\s+key$/, "");
  const aliased = KEY_ALIASES[cleaned] ?? cleaned;
  const parts = aliased.split(/\s*\+\s*|\s+/).filter(Boolean);
  const modifiers: AtomicLiveModifier[] = [];
  while (parts.length > 1 && MODIFIER_WORDS[parts[0]]) {
    const modifier = MODIFIER_WORDS[parts.shift()!];
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const rest = parts.join(" ");
  const name = KEY_ALIASES[rest] ?? rest;
  if (!KEY_NAME.test(name) || MODIFIER_WORDS[name]) return null;
  return key(name, ...modifiers);
}

/** The matcher gets the utterance with its lead-ins dropped and its case kept. */
function jumpPlan(where: string, ctx: InstantContext): InstantPlan {
  return isMac(ctx.platform)
    ? plan("jump", "Went to the " + where, key(where === "top" ? "up" : "down", "cmd"))
    : plan("jump", "Went to the " + where, key(where === "top" ? "home" : "end", "ctrl"));
}

type Matcher = (match: RegExpMatchArray, ctx: InstantContext, spoken: string) => InstantPlan | null;

// Words after "open" or "go to" that name a thing on screen, not an app: those
// requests go to the bot.
const NOT_AN_APP = /^(?:(?:a|an|the|my|your|our|this|that|some|it|them|those|these|over|again|here|there|up)\b|(?:new )?(?:tab|window|file|folder|link|page|website|site|url|top|bottom|next|previous|last)\b)/i;
const NOT_AN_APP_END = /\b(?:page|tab|website|site|folder|file|link|section|inbox)s?$/i;
const OPEN_VERB = /^(?:open(?: up)?|launch|start(?: up)?|fire up|bring up|pull up|switch (?:over )?to|go (?:over )?to)\s+/i;
const MAX_APP_WORDS = 4;

const COMMANDS: ReadonlyArray<[RegExp, Matcher]> = [
  [/^scroll(?: it| the page)?(?: (up|down|left|right))?(?: the page)?(?: (a little bit|a little|a bit|a tad|some|slightly|more|a lot|lots|way more|\d{1,2})(?: more)?)?$/, (m) => {
    const direction = (m[1] ?? "down") as ScrollDirection;
    return plan("scroll", "Scrolled " + direction, { type: "scroll", direction, amount: scrollAmount(m[2]) });
  }],
  [/^page (up|down)$/, (m) => plan("page", "Page " + m[1], key(m[1] === "up" ? "pageup" : "pagedown"))],
  [/^(?:(?:go|scroll|jump|move) to (?:the )?(top|bottom)(?: of the page)?|scroll all the way (up|down)|scroll (up|down) all the way)$/, (m, ctx) => {
    const direction = m[2] ?? m[3];
    const where = m[1] ?? (direction === "up" ? "top" : "bottom");
    return jumpPlan(where, ctx);
  }],
  [/^(?:again|more|a little more|a bit more|keep going|do that again|one more time)$/, (m, ctx) => {
    if (!ctx.last) return null;
    if (m[0].startsWith("a ") && ctx.last.id === "scroll") {
      const step = ctx.last.steps[0];
      if (step?.type === "scroll") return plan("scroll", ctx.last.label, { ...step, amount: LITTLE_SCROLL });
    }
    return { ...ctx.last, steps: ctx.last.steps.map((step) => ({ ...step })) };
  }],
  [/^(?:(?:open|make|create)(?: up)? (?:a )?)?new tab$/, (_m, ctx) => plan("new-tab", "Opened a new tab", key("t", primary(ctx.platform)))],
  [/^close (?:this |the |that |the current |current )?tab$/, (_m, ctx) => plan("close-tab", "Closed the tab", key("w", primary(ctx.platform)))],
  [/^(?:reopen|restore) (?:the )?(?:closed |last )?tab$/, (_m, ctx) => plan("reopen-tab", "Reopened the tab", key("t", primary(ctx.platform), "shift"))],
  [/^(?:go to |switch to )?(?:the )?next tab$/, () => plan("next-tab", "Next tab", key("tab", "ctrl"))],
  [/^(?:go to |switch to )?(?:the )?(?:previous|prev|last) tab$/, () => plan("previous-tab", "Previous tab", key("tab", "ctrl", "shift"))],
  [/^(?:go to |switch to )?tab ([1-9])$/, (m, ctx) => plan("tab-number", "Tab " + m[1], key(m[1], primary(ctx.platform)))],
  [/^(?:go )?back(?: (?:a|one) page)?$|^go (?:back )?to (?:the )?(?:previous|last) page$/, (_m, ctx) => plan("back", "Went back", isMac(ctx.platform) ? key("left", "cmd") : key("left", "option"))],
  [/^(?:go )?forward(?: (?:a|one) page)?$|^go (?:forward )?to (?:the )?next page$/, (_m, ctx) => plan("forward", "Went forward", isMac(ctx.platform) ? key("right", "cmd") : key("right", "option"))],
  [/^(?:refresh|reload)(?: (?:the |this )?page| it| that)?$/, (_m, ctx) => plan("reload", "Reloaded the page", key("r", primary(ctx.platform)))],
  [/^copy(?: that| this| it)?$/, (_m, ctx) => plan("copy", "Copied", key("c", primary(ctx.platform)))],
  [/^paste(?: it| that)?$/, (_m, ctx) => plan("paste", "Pasted", key("v", primary(ctx.platform)))],
  [/^cut(?: that| this| it)?$/, (_m, ctx) => plan("cut", "Cut", key("x", primary(ctx.platform)))],
  [/^undo(?: that)?$/, (_m, ctx) => plan("undo", "Undid that", key("z", primary(ctx.platform)))],
  [/^redo(?: that)?$/, (_m, ctx) => plan("redo", "Redid that", isMac(ctx.platform) ? key("z", "cmd", "shift") : key("y", "ctrl"))],
  [/^select all$/, (_m, ctx) => plan("select-all", "Selected all", key("a", primary(ctx.platform)))],
  [/^save(?: (?:it|this|the file))?$/, (_m, ctx) => plan("save", "Saved", key("s", primary(ctx.platform)))],
  [/^(?:(?:open|make|create)(?: up)? (?:a )?)?new window$/, (_m, ctx) => plan("new-window", "Opened a new window", key("n", primary(ctx.platform)))],
  // Only an explicit page search: "find the cheapest flight" is a request for
  // the bot, not a find-in-page.
  [/^(?:find (?:on|in) (?:this |the )?page|search (?:this |the )?page for) (.{1,200})$/, (_m, ctx, spoken) => {
    const text = spoken.replace(/^.*?\b(?:find (?:on|in) (?:this |the )?page|search (?:this |the )?page for)\s+/i, "").replace(/[.!?]+$/, "");
    return plan("find", "Searched the page for " + text, key("f", primary(ctx.platform)), { type: "type", text });
  }],
  [/^find$/, (_m, ctx) => plan("find", "Opened Find", key("f", primary(ctx.platform)))],
  [/^(?:press|hit|tap) (.{1,40})$/, (m) => {
    const step = parseChord(m[1]);
    return step ? plan("press", "Pressed " + m[1], step) : null;
  }],
  [/^(?:enter|return|submit|escape|esc|tab)$/, (m) => {
    const step = parseChord(m[0] === "submit" ? "return" : m[0]);
    return step ? plan("press", "Pressed " + m[0], step) : null;
  }],
  [/^type (.+)$/s, (_m, _ctx, spoken) => {
    const text = spoken.replace(/^.*?\btype\s+/is, "");
    if (!text || text.length > MAX_TYPE_CHARS) return null;
    return plan("type", "Typed " + text.length + " characters", { type: "type", text });
  }],
  // "open Calendar", "open up Codex", "launch Safari", "switch to Notes",
  // "go to Messages". Names that look like a web address, a thing on screen or
  // a longer request go to the bot instead.
  [/^(?:open(?: up)?|launch|start(?: up)?|fire up|bring up|pull up|switch (?:over )?to|go (?:over )?to) ([a-z0-9][a-z0-9 .&'-]{0,40})$/, (_m, ctx, spoken) => {
    // A Mac opens the app natively (launch + raise); elsewhere the bot opens apps.
    if (!isMac(ctx.platform)) return null;
    const app = stripTrailers(spoken).replace(OPEN_VERB, "").replace(/^the\s+/i, "").replace(/\s+(?:app|application)$/i, "").trim();
    if (!app || NOT_AN_APP.test(app) || NOT_AN_APP_END.test(app)) return null;
    if (/[/:]|\.[a-z]{2,}$/i.test(app) || app.split(" ").length > MAX_APP_WORDS) return null;
    return plan("open-app", "Opened " + app, { type: "open-app", app });
  }],
];

/** The instant plan for an utterance, or null when it needs the bot. */
export function parseInstantCommand(text: string, ctx: InstantContext): InstantPlan | null {
  const spoken = stripLeadIns(text);
  const normalized = normalizeUtterance(text);
  if (!normalized) return null;
  for (const [pattern, build] of COMMANDS) {
    const match = normalized.match(pattern);
    if (match) {
      const result = build(match, ctx, spoken);
      if (result) return result;
    }
  }
  return null;
}
