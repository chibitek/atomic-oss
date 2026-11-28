// Trusted login fill for the built-in browser. A bot names a Vault login;
// Atomic checks the grant against the page's real address, finds the sign-in
// fields itself and types the username and password. The bot never receives
// the password, and for as long as that browser session lives every way it
// could read the page back is guarded:
//
//   - page JavaScript (eval) and copy/cut shortcuts are refused;
//   - the password is removed from every text result (snapshot, read, text,
//     url, title), in plain and URL-encoded form;
//   - a screenshot is withheld while the password is readable on the page,
//     and is never written to a path the bot chose;
//   - a password field the bot edited is emptied before anything else runs,
//     so an edited copy of the password can never be shown and read;
//   - while the password is readable on the page, only looking and clicking
//     work, so it cannot be edited or probed there either.
//
// This guards Atomic's browser tools. An engine with a shell on this
// computer can reach the browser by other means; that is the limit the Vault
// spec states, not one this module removes.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { vaultOrigin } from "../../shared/vault.ts";
import { VaultError, type VaultStore } from "./store.ts";

export interface BrowserToolResult { content?: unknown[]; isError?: boolean }
/** One tool call on the engine, made by Atomic itself in the bot's session. */
export type BrowserCall = (name: string, args: Record<string, unknown>) => Promise<BrowserToolResult>;
export interface VaultFillAccess { store: VaultStore; ownerId: string; botId: string }

export const VAULT_FILL_TOOL = "vault_fill_login";
export const vaultFillTool = {
  name: VAULT_FILL_TOOL,
  description:
    "Sign in with a login saved in the person's Atomic Vault. Atomic types the username and password into the sign-in form on the current page itself, so you never see the password. Open the site's sign-in page first; it must be on the item's website. Item ids come from vault_request with no arguments. Then click the sign-in button. After a fill, eval and copy shortcuts are off in this browser.",
  inputSchema: {
    type: "object",
    properties: { item_id: { type: "string", description: "The login's id from vault_request." } },
    required: ["item_id"],
    additionalProperties: false,
  },
};

/** Advertise the fill tool beside the engine's own. */
export function withVaultFillTool(list: unknown): unknown {
  if (!list || typeof list !== "object" || !Array.isArray((list as { tools?: unknown }).tools)) return list;
  return { ...(list as object), tools: [...(list as { tools: unknown[] }).tools, vaultFillTool] };
}

const REFUSED = "This bot may not use that Vault login on this page. vault_request with no arguments lists each login's website.";
const EVAL_OFF = "Page JavaScript is off in this browser because a Vault password was filled. Use snapshot, click, fill and the other browser tools, or close the browser to start clean.";
const COPY_OFF = "Copy and cut shortcuts are off in this browser because a Vault password was filled.";
const SHOT_WITHHELD = "Screenshot withheld: a Vault password is readable on this page. Hide the password field's text, or use snapshot, which has it removed.";
const VALUE_SELECTOR_OFF = "Selectors that match on a field's value are off in this browser because a Vault password was filled. Select by id, name, role or label.";
const VALUE_SELECTOR = /\[\s*value\b|@value\b/i;
export const SCREENSHOT_WITHHELD: BrowserToolResult = { content: [{ type: "text", text: SHOT_WITHHELD }], isError: true };
const ALTERED = "The password field was changed after Atomic filled it, so Atomic emptied it. Call vault_fill_login again to sign in. Until this browser is closed, a password field on this site only accepts a Vault fill.";
const SHOWN = "A Vault password is readable on this page, so only looking and clicking work here: snapshot, get_text, click and scroll by @ref or CSS selector, navigation, tabs and close. Hide the password, sign in or leave the page to continue.";
const UNREADABLE = "Atomic could not check this page for a filled Vault password, so only looking and clicking work until it can: snapshot, get_text, click and scroll by @ref or CSS selector, navigation, tabs and close.";
/** What a bot may still call while the password is readable on the page.
 * Nothing here types, presses a key or matches on the page's text. */
const LOOK_ONLY = new Set(["snapshot", "get_text", "get_url", "get_title", "click", "scroll", "wait_ms", "wait_for_selector", "wait_for_load", "open", "back", "forward", "reload", "tab_new", "tab_list", "tab_switch", "tab_close", "tools_profiles"].map((name) => `agent_browser_${name}`));
/** A selector that matches on text answers yes or no about what the page shows. */
const TEXT_SELECTOR = /text|contains\s*\(/i;
const STALE = "This browser still holds a Vault password from before Atomic restarted. Close the browser with agent_browser_close, then open the page again.";
const COPY_KEYS = /^(?:(?:meta|control|ctrl|cmd|command)\+(?:shift\+)?(?:c|x|insert)|copy|cut)$/i;

const text = (value: string, isError = false): BrowserToolResult => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });
const textOf = (result: BrowserToolResult): string => (Array.isArray(result.content) ? result.content : [])
  .map((part) => part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "").join("\n");

/** Run a script that reports through one base64 marker, so the answer reads
 * the same however the engine quotes or wraps an eval result. */
async function pageReport<T>(call: BrowserCall, body: string): Promise<T | null> {
  const script = `(() => { const report = (value) => "af1:" + btoa(encodeURIComponent(JSON.stringify(value))) + ":1fa"; try { ${body} } catch (error) { return report({ failed: true }); } })()`;
  const result = await call("agent_browser_eval", { script });
  if (result.isError) return null;
  const match = /af1:([A-Za-z0-9+/=]+):1fa/.exec(textOf(result));
  if (!match) return null;
  try { return JSON.parse(decodeURIComponent(Buffer.from(match[1]!, "base64").toString("latin1"))) as T; } catch { return null; }
}

/** Find the sign-in fields in the top document and tag them for one fill.
 * Only a real password field receives the password: a bot cannot point it at
 * a field whose text it could read. Fields inside frames are never used. */
const locate = (tag: string) => `
  const visible = (el) => { const box = el.getBoundingClientRect(); const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none" && !el.disabled && !el.readOnly; };
  const inputs = [...document.querySelectorAll("input")].filter(visible);
  const named = (el) => (el.getAttribute("autocomplete") || "") + " " + (el.getAttribute("name") || "") + " " + (el.id || "");
  const textual = (el) => ["text", "email", "tel", ""].includes((el.getAttribute("type") || "").toLowerCase());
  const passwords = inputs.filter((el) => el.type === "password");
  const password = passwords.length === 1 ? passwords[0] : null;
  let user = null;
  if (password) {
    const scope = password.form ? [...password.form.querySelectorAll("input")].filter(visible) : inputs;
    const before = scope.filter((el) => textual(el) && (el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING));
    user = before.find((el) => /username|email/i.test(el.getAttribute("autocomplete") || "")) || before[before.length - 1] || null;
  } else if (passwords.length === 0) {
    const candidates = inputs.filter(textual);
    user = candidates.find((el) => /user|email|login|ident|account/i.test(named(el))) || (candidates.length === 1 ? candidates[0] : null);
  }
  const form = (password || user) ? (password || user).form : null;
  let action = location.origin;
  if (form && form.getAttribute("action")) { try { action = new URL(form.getAttribute("action"), location.href).origin; } catch (error) { action = "invalid"; } }
  for (const el of document.querySelectorAll("[data-atomic-vault]")) el.removeAttribute("data-atomic-vault");
  if (user) user.setAttribute("data-atomic-vault", ${JSON.stringify(`${tag}-u`)});
  if (password) password.setAttribute("data-atomic-vault", ${JSON.stringify(`${tag}-p`)});
  return report({ passwords: passwords.length, user: Boolean(user), password: Boolean(password), action, top: window.top === window });`;

const untag = `for (const el of document.querySelectorAll("[data-atomic-vault]")) el.removeAttribute("data-atomic-vault"); return report({ ok: true });`;

/** What Atomic reads from the page to judge it: everything a screenshot
 * could show as readable text (the page's text and the values of fields that
 * are not password fields), and the values held by the top document's
 * password fields. The password is never sent into the page to be compared
 * there, because a page the bot opened later could be built to catch it; the
 * comparison happens in Atomic. */
const READABLE_CAP = 3_000_000;
const inspect = `
  const out = []; const fields = []; let size = 0; let cut = false;
  const add = (value) => { if (typeof value !== "string" || !value) return; size += value.length; if (size > ${READABLE_CAP}) { cut = true; return; } out.push(value); };
  const scan = (doc) => {
    for (const el of doc.querySelectorAll("input, textarea")) {
      if (el.type !== "password") add(el.value);
      else if (doc === document && el.value) fields.push(String(el.value).slice(0, 10000));
    }
    add(doc.documentElement ? doc.documentElement.innerText : "");
    for (const frame of doc.querySelectorAll("iframe, frame")) { try { if (frame.contentDocument) scan(frame.contentDocument); } catch (error) { /* another origin */ } }
  };
  scan(document);
  return report({ origin: location.origin, texts: out, fields, cut });`;

/** Empty every password field in the top document the way typing would, so
 * a page that keeps its own copy of the value forgets it too. */
const empty = `
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const el of document.querySelectorAll("input")) {
    if (el.type !== "password" || !el.value) continue;
    set.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return report({ ok: true });`;

/** clean: no filled password is readable and none was edited. shown: one is
 * readable. altered: a password field on a site that was filled held
 * something else, and was emptied. unknown: the page could not be read. */
type PageState = "clean" | "shown" | "altered" | "unknown";

export class VaultFill {
  /** Browser session → the passwords filled into it, kept in memory only. */
  private readonly filled = new Map<string, Set<string>>();
  /** Browser session → the websites a password was filled on. */
  private readonly origins = new Map<string, Set<string>>();
  private readonly stateFile: () => string | null;

  /** `stateFile` names where tainted session names (never passwords) are
   * kept, so a browser that outlives an Atomic crash stays guarded. */
  constructor(stateFile: () => string | null = () => null) { this.stateFile = stateFile; }

  private remembered(): string[] {
    const file = this.stateFile();
    if (!file) return [];
    try {
      const value: unknown = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
    } catch { return []; }
  }

  private remember(session: string, held: boolean): void {
    const file = this.stateFile();
    if (!file) return;
    const sessions = new Set(this.remembered());
    if (held === sessions.has(session)) return;
    if (held) sessions.add(session); else sessions.delete(session);
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileAtomic(file, JSON.stringify([...sessions]), { mode: 0o600 });
    } catch { /* The in-memory guard still holds for this run. */ }
  }

  tainted(session: string): boolean { return this.filled.has(session) || this.remembered().includes(session); }
  /** A password was filled before Atomic restarted and the browser may still
   * hold it. Atomic no longer knows the value, so nothing can be checked. */
  private stale(session: string): boolean { return !this.filled.has(session) && this.remembered().includes(session); }
  /** The browser session ended: its pages, and the passwords in them, are gone. */
  clear(session: string): void { this.filled.delete(session); this.origins.delete(session); this.remember(session, false); }

  /** Each filled password as a page or an address could carry it: as typed,
   * percent-encoded, form-encoded with "+" or "%20" for a space, and escaped
   * for JSON or HTML. */
  private secrets(session: string): string[] {
    const out = new Set<string>();
    for (const secret of this.filled.get(session) ?? []) {
      if (!secret) continue;
      const form = new URLSearchParams({ v: secret }).toString().slice(2);
      const html = secret.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      for (const variant of [secret, encodeURIComponent(secret), encodeURI(secret), form, form.replace(/\+/g, "%20"), JSON.stringify(secret).slice(1, -1),
        html, html.replace(/"/g, "&quot;"), html.replace(/"/g, "&quot;").replace(/'/g, "&#39;")]) out.add(variant);
    }
    return [...out].sort((x, y) => y.length - x.length);
  }

  /** Before a bot's call reaches the engine: a refusal, or the arguments to send. */
  before(session: string, name: string, args: Record<string, unknown>): { refuse: BrowserToolResult } | { args: Record<string, unknown> } {
    if (!this.tainted(session)) return { args };
    if (this.stale(session) && name !== "agent_browser_close") return { refuse: text(STALE, true) };
    if (name === "agent_browser_eval") return { refuse: text(EVAL_OFF, true) };
    if (name === "agent_browser_press" && typeof args.key === "string" && COPY_KEYS.test(args.key.replace(/\s+/g, ""))) return { refuse: text(COPY_OFF, true) };
    // A selector that tests a field's value answers yes or no, which reads
    // the password out one character at a time.
    if (Object.entries(args).some(([key, value]) => /selector/i.test(key) && typeof value === "string" && VALUE_SELECTOR.test(value))) return { refuse: text(VALUE_SELECTOR_OFF, true) };
    if (name === "agent_browser_screenshot") {
      const { path: _path, screenshotDir: _dir, ...rest } = args;
      return { args: rest };
    }
    return { args };
  }

  /** Read the page and judge it. A password field on a filled website that
   * holds anything but a filled password was edited: it is emptied here,
   * before the bot's next call, because an edited copy would pass every
   * comparison once the site showed it as text. */
  private async state(session: string, call: BrowserCall): Promise<PageState> {
    const report = await pageReport<{ origin?: unknown; texts?: unknown; fields?: unknown; cut?: boolean; failed?: boolean }>(call, inspect).catch(() => null);
    if (!report || report.failed || report.cut || !Array.isArray(report.texts) || !Array.isArray(report.fields)) return "unknown";
    const filled = this.filled.get(session) ?? new Set<string>();
    const here = typeof report.origin === "string" && this.origins.get(session)?.has(report.origin) === true;
    const altered = here && report.fields.some((value) => typeof value !== "string" || !filled.has(value));
    if (altered) await pageReport(call, empty).catch(() => null);
    const secrets = this.secrets(session);
    const shown = report.texts.some((value) => typeof value === "string" && secrets.some((secret) => value.includes(secret)));
    return shown ? "shown" : altered ? "altered" : "clean";
  }

  /** Before a bot's call reaches the engine, after `before`: a refusal when
   * the page's state does not allow the call, or null to let it through. */
  async guard(session: string, name: string, args: Record<string, unknown>, call: BrowserCall): Promise<BrowserToolResult | null> {
    if (!this.tainted(session) || name === "agent_browser_close") return null;
    const state = await this.state(session, call);
    if (state === "clean") return null;
    if (state === "altered") return text(ALTERED, true);
    if (name === "agent_browser_screenshot") return SCREENSHOT_WITHHELD;
    const probing = Object.entries(args).some(([key, value]) => /selector/i.test(key) && typeof value === "string" && TEXT_SELECTOR.test(value));
    return LOOK_ONLY.has(name) && !probing ? null : text(state === "shown" ? SHOWN : UNREADABLE, true);
  }

  /** The result with every filled password removed from its text. Runs
   * before a long result is cut to size, so a cut can never leave part of a
   * password behind. */
  scrub<T>(session: string, result: T): T {
    if (!this.filled.has(session) || !result || typeof result !== "object" || !Array.isArray((result as BrowserToolResult).content)) return result;
    const secrets = this.secrets(session);
    const clean = (value: string) => secrets.reduce((out, secret) => out.split(secret).join("[redacted]"), value);
    return {
      ...result,
      content: (result as BrowserToolResult).content!.map((part) => part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? { ...(part as object), text: clean((part as { text: string }).text) } : part),
    };
  }

  /** After the engine answered a bot's call: the result the bot may see. */
  async after(session: string, result: BrowserToolResult, call: BrowserCall): Promise<BrowserToolResult> {
    if (!this.tainted(session) || !result || typeof result !== "object") return result;
    const state = await this.state(session, call);
    if (state === "altered") return text(ALTERED, true);
    const image = (Array.isArray(result.content) ? result.content : []).some((part) => part && typeof part === "object" && (part as { type?: unknown }).type !== "text");
    if (image && state !== "clean") return SCREENSHOT_WITHHELD;
    return this.scrub(session, result);
  }

  /** The vault_fill_login tool. Every refusal about the item reads the same
   * whether it is missing, not granted, expired, not a login or for another site. */
  async fill(session: string, access: VaultFillAccess | null, args: Record<string, unknown>, call: BrowserCall, now = Date.now()): Promise<BrowserToolResult> {
    if (this.stale(session)) return text(STALE, true);
    if (!access) return text("Vault is locked on this computer. It unlocks when the Atomic desktop app is open.", true);
    const itemId = typeof args.item_id === "string" ? args.item_id : "";
    if (!/^[0-9a-f-]{36}$/.test(itemId)) return text("vault_fill_login needs item_id from vault_request.", true);
    const pageOrigin = async () => vaultOrigin(textOf(await call("agent_browser_get_url", {})).match(/https:\/\/[^\s"'<>]+/)?.[0] ?? "");
    const destination = await pageOrigin();
    if (!destination) return text("Open the site's sign-in page (an https:// address) before filling a login.", true);
    let login;
    try { login = access.store.loginFor({ ownerId: access.ownerId, botId: access.botId, destination }, itemId, now); }
    catch (error) { return text(error instanceof VaultError ? error.message : "Vault could not complete the request.", true); }
    if (!login) return text(REFUSED, true);

    const tag = randomBytes(8).toString("hex");
    const found = await pageReport<{ passwords: number; user: boolean; password: boolean; action: string; top: boolean; failed?: boolean }>(call, locate(tag));
    if (!found || found.failed) return text("The sign-in form could not be read on this page.", true);
    try {
      if (!found.top) return text("The sign-in form is inside a frame. Open the sign-in page directly.", true);
      if (found.passwords > 1) return text("This page has more than one password field, so it looks like a sign-up or change-password form. A saved login is only filled into a sign-in form.", true);
      if (!found.user && !found.password) return text("No sign-in field was found on this page. Open the sign-in form first.", true);
      if (found.action !== destination) return text("This form sends what is typed to a different website, so the login was not filled.", true);
      if (found.user) {
        const typed = await call("agent_browser_fill", { selector: `[data-atomic-vault="${tag}-u"]`, text: login.username });
        if (typed.isError) return text("The username field could not be filled.", true);
      }
      if (!found.password) return text("Filled the username. Continue to the password step, then call vault_fill_login again.");
      // The page may have moved while the username was typed.
      if (await pageOrigin() !== destination) return text("The page changed before the password was typed, so it was not filled.", true);
      // From here the password is in the page: guard the session first.
      const set = this.filled.get(session) ?? new Set<string>();
      set.add(login.password);
      this.filled.set(session, set);
      this.origins.set(session, (this.origins.get(session) ?? new Set<string>()).add(destination));
      this.remember(session, true);
      const typed = await call("agent_browser_fill", { selector: `[data-atomic-vault="${tag}-p"]`, text: login.password });
      if (typed.isError) return text("The password field could not be filled.", true);
      return text(found.user ? "Filled the username and password. Click the sign-in button to continue." : "Filled the password. Click the sign-in button to continue.");
    } finally {
      await pageReport(call, untag).catch(() => null);
    }
  }
}
