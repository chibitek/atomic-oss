// Timers, alarms and reminders asked for in plain words: "set a timer for 11
// minutes", "wake me at 7", "how long is left?", "remind me to call Sam at 3".
// Read by rules, never a model (LOCK 2026-10-07). The whole request has to
// match: anything else, or anything repeating, returns null and goes to the bot.
//
// ios/Sources/CompanionCore/TimerCommands.swift is the same grammar for the
// iPhone. Both run shared/timer-commands.vectors.json, so change them together.

export type TimerTarget = "timer" | "alarm" | "any";

export type TimerCommand =
  | { kind: "timer"; durationMs: number; label: string }
  | { kind: "alarm"; at: number; label: string }
  | { kind: "reminder"; title: string; at: number | null }
  /** `named` is false for "how long is left?", which may not be about a timer. */
  | { kind: "query"; target: TimerTarget; named: boolean }
  | { kind: "cancel"; target: TimerTarget; all: boolean; label: string; durationMs: number | null }
  /** Only about something ringing now. */
  | { kind: "silence" }
  | { kind: "snooze"; durationMs: number };

const MAX_CHARS = 200;
const SECOND = 1_000, MINUTE = 60_000, HOUR = 3_600_000;
export const MAX_TIMER_MS = 24 * HOUR;
export const SNOOZE_MS = 9 * MINUTE;

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "11", "2.5", "eleven", "twenty five", "a": a count, or null. */
function count(text: string): number | null {
  if (/^\d{1,5}(?:\.\d{1,2})?$/.test(text)) return Number(text);
  if (text === "a" || text === "an") return 1;
  const [first, second, ...rest] = text.split(" ");
  if (rest.length) return null;
  const tens = TENS.indexOf(first);
  if (tens >= 0) {
    if (second === undefined) return (tens + 2) * 10;
    const one = ONES.indexOf(second);
    return one >= 1 && one <= 9 ? (tens + 2) * 10 + one : null;
  }
  const one = ONES.indexOf(first);
  return one >= 0 && second === undefined ? one : null;
}

function unit(text: string): number | null {
  if (/^(?:hours?|hrs?|h)$/.test(text)) return HOUR;
  if (/^(?:minutes?|mins?|m)$/.test(text)) return MINUTE;
  if (/^(?:seconds?|secs?|s)$/.test(text)) return SECOND;
  return null;
}

/** "11 minutes", "1h30m", "an hour and a half", "half an hour" in milliseconds, or null. */
export function parseDuration(raw: string): number | null {
  const text = raw.toLowerCase().replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2").replace(/[-,]/g, " ").replace(/\s+/g, " ").trim();
  let ms = 0;
  let m = text.match(/^(?:a |one )?half (?:an? )?(hour|minute)$/);
  if (m) ms = unit(m[1])! / 2;
  else if (/^(?:a |one )?quarter (?:of an )?hour$/.test(text)) ms = HOUR / 4;
  else if ((m = text.match(/^(.+?) and a half ([a-z]+)$/)) || (m = text.match(/^(.+?) ([a-z]+) and a half$/))) {
    const n = count(m[1]), size = unit(m[2]);
    if (n === null || size === null) return null;
    ms = (n + 0.5) * size;
  } else {
    let last = Infinity;
    let number: string[] = [];
    for (const word of text.split(" ")) {
      if (word === "and" && !number.length && ms) continue;
      const size = unit(word);
      if (size === null) { number.push(word); continue; }
      const n = count(number.join(" "));
      if (n === null || size >= last) return null;
      ms += n * size;
      last = size;
      number = [];
    }
    if (number.length) return null;
  }
  ms = Math.round(ms);
  return ms >= SECOND && ms <= MAX_TIMER_MS ? ms : null;
}

interface Clock { hour: number; minute: number; /** True when am or pm was not said. */ either: boolean; /** Only a number, with no "at". */ bare: boolean }

function clock(raw: string): Clock | null {
  const said = /^(?:at|by|for) /.test(raw);
  let text = raw.replace(/^(?:at|by|for) /, "").replace(/\b([ap])\.? ?m\b\.?/g, "$1m");
  if (text === "noon" || text === "midday") return { hour: 12, minute: 0, either: false, bare: false };
  if (text === "midnight") return { hour: 0, minute: 0, either: false, bare: false };
  let half: "am" | "pm" | null = null;
  const part = text.match(/^(.+?)(?: ?(am|pm)| in the (morning|afternoon|evening)| (at night))$/);
  if (part) {
    half = part[2] === "am" || part[3] === "morning" ? "am" : "pm";
    text = part[1];
  }
  let hour: number | null;
  let minute = 0;
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^(half|quarter) (past|to) (.+)$/))) {
    if (m[1] === "half" && m[2] === "to") return null;
    hour = count(m[3]);
    minute = m[1] === "half" ? 30 : 15;
    if (hour !== null && m[2] === "to") { hour = hour === 1 ? 12 : hour - 1; minute = 45; }
  } else if ((m = text.match(/^(\d{1,2}):(\d{2})$/))) {
    hour = Number(m[1]);
    minute = Number(m[2]);
  } else if ((m = text.match(/^(.+?) o'?clock$/))) {
    hour = count(m[1]);
  } else {
    hour = /^an?$/.test(text) ? null : count(text);
    if (hour === null || hour > 23) {
      const words = text.split(" ");
      hour = words.length > 1 && !/^an?$/.test(words[0]) ? count(words[0]) : null;
      const minutes = words.length > 1 ? count(words.slice(1).join(" ")) : null;
      if (hour === null || minutes === null || minutes < 10) return null;
      minute = minutes;
    }
  }
  if (hour === null || !Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return null;
  const bare = !said && !part && !/[:']|clock|past|to /.test(text);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    return { hour: (hour % 12) + (half === "pm" ? 12 : 0), minute, either: false, bare };
  }
  return { hour, minute, either: hour >= 1 && hour <= 12, bare };
}

const PART_HOUR = { morning: 9, afternoon: 15, evening: 19, night: 20 } as const;
type DayPart = keyof typeof PART_HOUR;

/** When a spoken time next comes, in this computer's time zone. `needsClock`
 * refuses a day on its own ("tomorrow"), which is no time for an alarm. */
export function parseWhen(raw: string, now: number, options: { needsClock: boolean; allowBare: boolean }): number | null {
  const text = raw.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const relative = text.match(/^in (.+)$/) ?? text.match(/^(.+) from now$/);
  if (relative) {
    const ms = parseDuration(relative[1]);
    return ms === null ? null : now + ms;
  }
  const DAY = "(?:(?:on |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)|(today|tonight|tomorrow)|this(?= (?:morning|afternoon|evening)))(?: (morning|afternoon|evening|night))?";
  let day: RegExpMatchArray | null = null;
  let time = text;
  const first = text.match(new RegExp("^" + DAY + "(?: (.+))?$"));
  const last = first ? null : text.match(new RegExp("^(.+?) " + DAY + "$"));
  if (first) { day = first; time = first[4] ?? ""; }
  else if (last) { day = [last[0], last[2], last[3], last[4]] as RegExpMatchArray; time = last[1]; }

  const at = time ? clock(time) : null;
  if (time && !at) return null;
  if (!at && (options.needsClock || !day)) return null;
  if (at?.bare && !day && !options.allowBare) return null;

  const part = (day?.[3] ?? (day?.[2] === "tonight" ? "night" : undefined)) as DayPart | undefined;
  const today = new Date(now);
  const on = (offset: number, hour: number, minute: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, hour, minute).getTime();

  const hours: number[] = [];
  if (!at) hours.push(PART_HOUR[part ?? "morning"]);
  else if (!at.either) hours.push(at.hour);
  else if (part) hours.push((at.hour % 12) + (part === "morning" ? 0 : 12));
  else hours.push(at.hour % 12, (at.hour % 12) + 12);
  const minute = at?.minute ?? 0;

  if (!day) {
    const upcoming = [0, 1].flatMap((offset) => hours.map((hour) => on(offset, hour, minute))).filter((t) => t > now);
    return Math.min(...upcoming);
  }
  // A day was named and am or pm was not: an alarm is for the morning, and a
  // reminder for the hours people are up (1 to 6 is the afternoon).
  const chosen = hours.length === 1 ? hours[0]
    : at!.hour === 12 || (!options.needsClock && at!.hour < 7) ? hours[1] : hours[0];
  if (day[2] === "tomorrow") return on(1, chosen, minute);
  if (day[1]) {
    const ahead = (WEEKDAYS.indexOf(day[1]) - today.getDay() + 7) % 7;
    const found = on(ahead, chosen, minute);
    return found > now ? found : on(ahead + 7, chosen, minute);
  }
  const later = hours.map((hour) => on(0, hour, minute)).filter((t) => t > now);
  return later.length ? later[0] : null;
}

const LEAD_IN = /^(?:hey|hi|ok|okay|alright|all right|so|now|and|also|just|please|yeah|um+|uh+|go ahead and|can you|could you|would you|will you|i need you to|i want you to|i'd like you to|chibi|atomic)(?=[\s,.:;!?-])[\s,.:;!?-]*/i;
const TRAILER = /(?:[,.!?]*\s+(?:please|for me|thanks|thank you|right now|now)|[\s.!?,;:]+)$/i;
/** Something about time that these rules did not read, so the bot should. */
const TIMEY = /\b(?:every|each|daily|weekly|monthly|hourly|when|whenever|before|after|until|next|today|tonight|tomorrow|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekdays?|weekends?|january|february|march|april|may|june|july|august|september|october|november|december|minutes?|hours?|days?|weeks?|months?|o'?clock|at \d+|in \d+|by \d+|on the \d+|\d+ ?[ap]m|\d+:\d\d|\d+\/\d+)\b/i;
const REPEATS = /\b(?:every|each|daily|weekly|monthly|hourly|weekdays|weekends|(?:mon|tues|wednes|thurs|fri|satur|sun)days)\b/i;

const VERB = "(?:(?:set|start|create|make|begin|run|add|give me|i need|i want|put on)(?: me)? )?";
const ARTICLE = "(?:(?:an?|the|my|another|new) )*";
const NAMED = "(?:for|called|named|labell?ed) (?:the |my )?(.{1,60})";

function tidy(text: string): string {
  let out = text.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 12; i++) {
    const next = out.replace(LEAD_IN, "").replace(TRAILER, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

const LABEL = /^[\p{L}\p{N}][\p{L}\p{N}' &-]{0,59}$/u;
function label(raw: string | undefined): string | null {
  const text = (raw ?? "").replace(/^(?:the|my|an?) /i, "").trim();
  if (!text) return "";
  return LABEL.test(text) && text.split(" ").length <= 5 ? text : null;
}

/** "8 minute pasta" before the word "timer": a duration, then maybe a name. */
function durationThenLabel(raw: string): { durationMs: number; label: string } | null {
  const words = raw.split(" ");
  for (let end = words.length; end > 0; end--) {
    const durationMs = parseDuration(words.slice(0, end).join(" "));
    if (durationMs === null) continue;
    const name = label(words.slice(end).join(" "));
    return name === null ? null : { durationMs, label: name };
  }
  return null;
}

function setCommand(text: string, now: number): TimerCommand | null {
  let m = text.match(new RegExp("^" + VERB + ARTICLE + "(?:(.{1,40}?) )?(timer|alarm)(?: (?:for|of|at))? (.+?)(?: " + NAMED + ")?$", "i"));
  if (m) {
    const name = label(m[1] || m[4]);
    const durationMs = parseDuration(m[3].replace(/^in /i, ""));
    if (name !== null && durationMs !== null) return { kind: "timer", durationMs, label: name };
    const at = name === null ? null : parseWhen(m[3], now, { needsClock: true, allowBare: true });
    if (name !== null && at !== null) return { kind: "alarm", at, label: name };
  }
  m = text.match(new RegExp("^" + VERB + "(?:(?:the|my|another|new) )*(.+?)[ -]timer(?: " + NAMED + ")?$", "i"));
  if (m) {
    const found = durationThenLabel(m[1]) ?? durationThenLabel(m[1].replace(/^an? /i, ""));
    const name = found ? label(m[2]) : null;
    if (found && name !== null) return { kind: "timer", durationMs: found.durationMs, label: found.label || name };
  }
  m = text.match(/^count ?down (?:from |for )?(.+)$/i) ?? text.match(/^(?:buzz|alert|ping) me in (.+)$/i);
  if (m) {
    const durationMs = parseDuration(m[1]);
    if (durationMs !== null) return { kind: "timer", durationMs, label: "" };
  }
  m = text.match(/^wake me(?: up)? (.+)$/i);
  if (m) {
    const at = parseWhen(m[1], now, { needsClock: true, allowBare: true });
    if (at !== null) return { kind: "alarm", at, label: "Wake up" };
  }
  return null;
}

function reminderCommand(text: string, now: number): TimerCommand | null {
  if (REPEATS.test(text)) return null;
  const list = text.match(/^add (.+) to (?:my |the )?reminders(?: list)?$/i);
  if (list) return TIMEY.test(list[1]) ? null : { kind: "reminder", title: capital(list[1]), at: null };

  const early = text.match(/^remind me (.+?) (?:to|about|that) (.+)$/i);
  if (early) {
    const at = parseWhen(early[1], now, { needsClock: false, allowBare: true });
    if (at !== null) return { kind: "reminder", title: capital(early[2]), at };
  }
  const m = text.match(/^(?:remind me|(?:set|add|create|make) (?:me )?an? reminder) (?:to|about|for) (.+)$/i);
  if (!m) return null;
  const words = m[1].split(" ");
  for (let start = 1; start < words.length; start++) {
    const at = parseWhen(words.slice(start).join(" "), now, { needsClock: false, allowBare: false });
    if (at === null) continue;
    // "Bob next Friday": part of the time was left in the title, so it was not understood.
    const title = words.slice(0, start).join(" ");
    return TIMEY.test(title) ? null : { kind: "reminder", title: capital(title), at };
  }
  return TIMEY.test(m[1]) ? null : { kind: "reminder", title: capital(m[1]), at: null };
}

function capital(text: string): string {
  const clean = text.replace(/[\s,.;:]+$/, "");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

const target = (word: string | undefined): TimerTarget => !word ? "any" : /^alarm/i.test(word) ? "alarm" : "timer";

const QUERIES: readonly RegExp[] = [
/^how (?:much|long)(?: time| longer)?(?: is| do i have|'s)? (?:left|remaining)$/i,
  /^how (?:much|long)(?: time| longer)?(?: is| do i have|'s)? (?:left|remaining) (?:on|in|for)(?: (?:the|my))?(?: .{1,40}?)? (timers?|alarms?)$/i,
  /^(?:check|show|list|what(?:'s| is| are))(?: me)?(?: on)?(?: (?:the|my|all))*(?: active| running)? (timers?|alarms?)(?: status| at| running| set| on)?$/i,
  /^(?:do i have|are there|is there)(?: an?| any)?(?: active| running)? (timers?|alarms?)(?: running| set| on| going)?$/i,
  /^when(?:'s| is| does| will)(?: the| my) (timer|alarm)(?: go off| going off| end| done| set for| up)?$/i,
  /^(timer|alarm) status$/i,
];

export function parseTimerCommand(raw: string, now: number): TimerCommand | null {
  if (raw.length > MAX_CHARS || /[\n\r]/.test(raw.trim())) return null;
  const text = tidy(raw);
  if (!text) return null;

  if (/^(?:stop|stop it|dismiss|dismiss it|silence|quiet|shut up|enough|turn it off)$/i.test(text)) return { kind: "silence" };
  let m = text.match(/^snooze(?: it| the alarm| the timer| my alarm)?(?: (?:for )?(.+))?$/i);
  if (m) {
    const durationMs = m[1] ? parseDuration(m[1]) : SNOOZE_MS;
    return durationMs === null ? null : { kind: "snooze", durationMs };
  }
  m = text.match(/^(?:cancel|stop|delete|remove|clear|end|turn off|kill|dismiss|silence)(?: (all))?(?: of)?(?: (?:my|the|that|this|those|both))*(?: (.{1,40}?))? ?\b(timers?|alarms?)(?: for (?:the |my )?(.{1,40}))?$/i);
  if (m) {
    const name = label(m[2] || m[4]);
    if (name === null) return null;
    const durationMs = name ? parseDuration(name) : null;
    return { kind: "cancel", target: target(m[3]), all: Boolean(m[1]) || /s$/i.test(m[3]), label: durationMs === null ? name : "", durationMs };
  }
  for (const query of QUERIES) {
    m = text.match(query);
    if (m) return { kind: "query", target: target(m[1]), named: Boolean(m[1]) };
  }
  return setCommand(text, now) ?? reminderCommand(text, now);
}

/** "11 minutes", "1 hour 30 minutes", "45 seconds". */
export function spokenDuration(ms: number): string {
  let left = Math.max(1, Math.round(ms / SECOND));
  const parts: string[] = [];
  for (const [size, name] of [[3_600, "hour"], [60, "minute"], [1, "second"]] as const) {
    const n = Math.floor(left / size);
    left -= n * size;
    if (n) parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
  }
  return parts.join(" ");
}

/** "7:00 AM", "tomorrow at 7:00 AM", "Friday at 7:00 AM". */
export function spokenTime(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\u202f/g, " ");
  const midnight = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((midnight(at) - midnight(now)) / (24 * HOUR));
  if (days === 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  return `${new Date(at).toLocaleDateString("en-US", days < 7 ? { weekday: "long" } : { month: "long", day: "numeric" })} at ${time}`;
}
