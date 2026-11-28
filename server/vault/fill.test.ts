import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { VAULT_FILL_TOOL, VaultFill, withVaultFillTool, type BrowserCall, type BrowserToolResult } from "./fill.ts";
import { BrowserRuntime } from "../browser-runtime.ts";
import { shapeBrowserToolResult } from "../browser-tool-shape.ts";
import { VaultStore } from "./store.ts";

const owner = "00000000-0000-4000-8000-000000000001";
const bot = "00000000-0000-4000-8000-0000000000b1";
const other = "00000000-0000-4000-8000-0000000000b2";
// Fictional values, used only inside this temporary fixture.
const USERNAME = "fixture.person@example.test";
const PASSWORD = "Fixture pass&word-7Qx!";
const SITE = "https://shop.example";
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

const marker = (value: unknown) => `af1:${Buffer.from(encodeURIComponent(JSON.stringify(value)), "latin1").toString("base64")}:1fa`;
const textOf = (result: BrowserToolResult) => (result.content ?? []).map((part) => (part as { text?: string }).text ?? "").join("\n");

/** A stand-in engine: one page with an address, the form facts the locate
 * script would report, and whatever text is readable on it. */
function fixture(page: Partial<{ url: string; passwords: number; user: boolean; password: boolean; action: string; top: boolean; texts: string[]; fields: string[] }> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-fill-"));
  directories.push(directory);
  const store = new VaultStore(join(directory, "vault"), randomBytes(32));
  const login = store.create(owner, { kind: "login", label: "Shop", hints: "", botIds: [bot], expiresAt: null, website: SITE, username: USERNAME, password: PASSWORD });
  const state = { url: `${SITE}/login`, passwords: 1, user: true, password: true, action: SITE, top: true, texts: ["Sign in"], fields: [] as string[], ...page };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const guard: { atPasswordFill?: boolean } = {};
  const file = join(directory, "filled-sessions.json");
  const fill = new VaultFill(() => file);
  const call: BrowserCall = async (name, args) => {
    calls.push({ name, args });
    if (name === "agent_browser_get_url") return { content: [{ type: "text", text: state.url }] };
    if (name === "agent_browser_fill") {
      if (String(args.selector).endsWith('-p"]')) { guard.atPasswordFill = fill.tainted("s1"); state.fields = [String(args.text)]; }
      return { content: [{ type: "text", text: "Done" }] };
    }
    if (name === "agent_browser_eval") {
      const script = String(args.script);
      if (script.includes("compareDocumentPosition")) return { content: [{ type: "text", text: `"${marker({ passwords: state.passwords, user: state.user, password: state.password, action: state.action, top: state.top })}"` }] };
      if (script.includes("texts: out")) return { content: [{ type: "text", text: marker({ origin: new URL(state.url).origin, texts: state.texts, fields: state.fields, cut: false }) }] };
      if (script.includes('set.call(el, "")')) state.fields = [];
      return { content: [{ type: "text", text: marker({ ok: true }) }] };
    }
    return { content: [] };
  };
  const access = (botId = bot) => ({ store, ownerId: owner, botId });
  return { store, login, state, calls, guard, fill, call, access, file };
}

it("types the username and the password itself, and guards the session before the password is typed", async () => {
  const f = fixture();
  const result = await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);

  expect(result).toEqual({ content: [{ type: "text", text: "Filled the username and password. Click the sign-in button to continue." }] });
  const fills = f.calls.filter((entry) => entry.name === "agent_browser_fill");
  expect(fills.map((entry) => entry.args.text)).toEqual([USERNAME, PASSWORD]);
  expect(fills.every((entry) => /^\[data-atomic-vault="[0-9a-f]{16}-[up]"\]$/.test(String(entry.args.selector)))).toBe(true);
  expect(f.guard.atPasswordFill).toBe(true);
  // The password is never sent into the page in a script.
  expect(f.calls.filter((entry) => entry.name === "agent_browser_eval").some((entry) => String(entry.args.script).includes(PASSWORD))).toBe(false);
  expect(JSON.parse(readFileSync(f.file, "utf8"))).toEqual(["s1"]);
  expect(readFileSync(f.file, "utf8")).not.toContain("Fixture");
});

it("gives one refusal, and types nothing, for an ungranted bot, another website, an expired grant, an API key and an unknown id", async () => {
  const f = fixture();
  const key = f.store.create(owner, { kind: "apiKey", label: "Key", hints: "", botIds: [bot], expiresAt: null, origins: [SITE], header: "x-key", prefix: "", secret: "fixture_key" });
  const expiring = f.store.create(owner, { kind: "login", label: "Old", hints: "", botIds: [bot], expiresAt: 2_000, website: SITE, username: "u", password: "fixture-old" });
  const refusals = [
    await f.fill.fill("s1", f.access(other), { item_id: f.login.id }, f.call),
    await f.fill.fill("s1", f.access(), { item_id: expiring.id }, f.call, 3_000),
    await f.fill.fill("s1", f.access(), { item_id: key.id }, f.call),
    await f.fill.fill("s1", f.access(), { item_id: "00000000-0000-4000-8000-00000000dead" }, f.call),
  ];
  f.state.url = "https://shop.example.evil.example/login";
  refusals.push(await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call));
  expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
  expect(refusals[0]!.isError).toBe(true);
  expect(f.calls.some((entry) => entry.name === "agent_browser_fill")).toBe(false);
  expect(f.fill.tainted("s1")).toBe(false);
});

it("does not fill a sign-up form, a form that posts elsewhere, a page with no sign-in field, a plain http page or a locked vault", async () => {
  for (const [page, message] of [
    [{ passwords: 2, password: false }, /more than one password field/],
    [{ action: "https://elsewhere.example" }, /different website/],
    [{ user: false, password: false, passwords: 0 }, /No sign-in field/],
    [{ top: false }, /inside a frame/],
    [{ url: "http://shop.example/login" }, /https:\/\/ address/],
  ] as const) {
    const f = fixture(page);
    const result = await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
    expect(result.isError, String(message)).toBe(true);
    expect(textOf(result)).toMatch(message);
    expect(f.calls.some((entry) => entry.name === "agent_browser_fill")).toBe(false);
    expect(f.fill.tainted("s1")).toBe(false);
  }
  const f = fixture();
  expect(textOf(await f.fill.fill("s1", null, { item_id: f.login.id }, f.call))).toMatch(/Vault is locked/);
});

it("fills only the username on the first step of a two-step sign-in, and stops if the page moves before the password", async () => {
  const first = fixture({ passwords: 0, password: false });
  expect(textOf(await first.fill.fill("s1", first.access(), { item_id: first.login.id }, first.call))).toMatch(/Filled the username\. Continue to the password step/);
  expect(first.calls.filter((entry) => entry.name === "agent_browser_fill").map((entry) => entry.args.text)).toEqual([USERNAME]);
  expect(first.fill.tainted("s1")).toBe(false);

  const moved = fixture();
  const call: typeof moved.call = async (name, args) => {
    const result = await moved.call(name, args);
    if (name === "agent_browser_fill") moved.state.url = "https://elsewhere.example/";
    return result;
  };
  expect(textOf(await moved.fill.fill("s1", moved.access(), { item_id: moved.login.id }, call))).toMatch(/page changed before the password/);
  expect(moved.calls.filter((entry) => entry.name === "agent_browser_fill").map((entry) => entry.args.text)).toEqual([USERNAME]);
});

it("after a fill: refuses page JavaScript, copy shortcuts and value selectors, and strips bot-chosen screenshot paths", async () => {
  const f = fixture();
  expect(f.fill.before("s1", "agent_browser_eval", { script: "1" })).toEqual({ args: { script: "1" } });
  await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);

  expect(f.fill.before("s1", "agent_browser_eval", { script: "1" })).toHaveProperty("refuse");
  for (const key of ["Meta+c", "Control+X", "ctrl + c", "Cmd+Shift+C", "Control+Insert", "Copy"]) expect(f.fill.before("s1", "agent_browser_press", { key }), key).toHaveProperty("refuse");
  expect(f.fill.before("s1", "agent_browser_press", { key: "Enter" })).toEqual({ args: { key: "Enter" } });
  for (const selector of ['input[value^="F"]', "input[ value*=x]", '//input[starts-with(@value,"F")]']) expect(f.fill.before("s1", "agent_browser_wait_for_selector", { selector }), selector).toHaveProperty("refuse");
  expect(f.fill.before("s1", "agent_browser_click", { selector: "#go" })).toEqual({ args: { selector: "#go" } });
  expect(f.fill.before("s1", "agent_browser_screenshot", { path: "/tmp/x.png", screenshotDir: "/tmp", fullPage: true })).toEqual({ args: { fullPage: true } });
  // Another browser session is untouched.
  expect(f.fill.before("s2", "agent_browser_eval", { script: "1" })).toEqual({ args: { script: "1" } });
});

it("after a fill: removes the password from text in every encoding and withholds a screenshot that would show it", async () => {
  const f = fixture();
  await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
  const form = new URLSearchParams({ v: PASSWORD }).toString().slice(2);
  const leaky = { content: [{ type: "text", text: `value: ${PASSWORD} | ${encodeURIComponent(PASSWORD)} | ${form} | ${form.replace(/\+/g, "%20")} | ${encodeURI(PASSWORD)}` }] };
  const scrubbed = textOf(await f.fill.after("s1", leaky, f.call));
  expect(scrubbed).toBe("value: [redacted] | [redacted] | [redacted] | [redacted] | [redacted]");

  const shot = { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] };
  expect(await f.fill.after("s1", shot, f.call)).toEqual(shot);
  f.state.texts = ["Sign in", PASSWORD];
  expect(await f.fill.guard("s1", "agent_browser_screenshot", {}, f.call)).toHaveProperty("isError", true);
  const withheld = await f.fill.after("s1", shot, f.call);
  expect(withheld.isError).toBe(true);
  expect(JSON.stringify(withheld)).not.toContain("AAAA");
  // A page that cannot be read counts as showing it.
  expect(await f.fill.after("s1", shot, async () => ({ isError: true }))).toHaveProperty("isError", true);
  // A session with no fill is passed through untouched.
  expect(await f.fill.after("s2", leaky, f.call)).toBe(leaky);
});

it("after a fill: empties a password field the bot edited, before an edited copy can be shown and read", async () => {
  const f = fixture();
  await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
  expect(await f.fill.guard("s1", "agent_browser_press", { key: "Z" }, f.call)).toBeNull();

  // One typed character, one deleted character, and a value of the bot's own.
  for (const edited of [`${PASSWORD.slice(0, 5)}Z${PASSWORD.slice(5)}`, PASSWORD.slice(0, -1), "anything"]) {
    f.state.fields = [edited];
    const pressed = await f.fill.after("s1", { content: [{ type: "text", text: "Done" }] }, f.call);
    expect(pressed.isError, edited).toBe(true);
    expect(textOf(pressed)).toMatch(/Atomic emptied it\. Call vault_fill_login again/);
    expect(f.state.fields).toEqual([]);
    expect(await f.fill.guard("s1", "agent_browser_click", { selector: "#show" }, f.call)).toBeNull();
  }
  // Changed between two calls, by the page itself: the next call is refused.
  f.state.fields = ["anything"];
  expect(await f.fill.guard("s1", "agent_browser_click", { selector: "#show" }, f.call)).toHaveProperty("isError", true);
  expect(f.state.fields).toEqual([]);
  // On a website that was never filled, a bot may type a password of its own.
  f.state.url = "https://elsewhere.example/login";
  f.state.fields = ["anything"];
  expect(await f.fill.guard("s1", "agent_browser_click", { selector: "#go" }, f.call)).toBeNull();
  expect(f.state.fields).toEqual(["anything"]);
  expect(f.calls.filter((entry) => entry.name === "agent_browser_eval").some((entry) => String(entry.args.script).includes("Fixture"))).toBe(false);
});

it("while the password is readable on the page, or the page cannot be checked, only looking and clicking work", async () => {
  const f = fixture();
  await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
  f.state.texts = ["Sign in", PASSWORD];
  for (const name of ["agent_browser_press", "agent_browser_type", "agent_browser_fill", "agent_browser_select", "agent_browser_check", "agent_browser_read", "agent_browser_wait_for_text"]) {
    expect(textOf((await f.fill.guard("s1", name, {}, f.call))!), name).toMatch(/only looking and clicking work/);
  }
  for (const name of ["agent_browser_snapshot", "agent_browser_get_text", "agent_browser_open", "agent_browser_tab_switch", "agent_browser_close"]) expect(await f.fill.guard("s1", name, {}, f.call), name).toBeNull();
  expect(await f.fill.guard("s1", "agent_browser_click", { selector: "@e2" }, f.call)).toBeNull();
  // A selector that matches on text would answer yes or no about the password.
  for (const selector of ["text=Fix", 'p:has-text("F")', '//p[contains(., "F")]']) expect(await f.fill.guard("s1", "agent_browser_click", { selector }, f.call), selector).toHaveProperty("isError", true);
  expect(textOf((await f.fill.guard("s1", "agent_browser_press", { key: "Z" }, async () => ({ isError: true })))!)).toMatch(/could not check this page/);
  // Hidden again: everything works.
  f.state.texts = ["Sign in"];
  expect(await f.fill.guard("s1", "agent_browser_press", { key: "Enter" }, f.call)).toBeNull();
});

it("removes the password before a long result is cut to size, and in its JSON and HTML forms", async () => {
  const f = fixture();
  const odd = f.store.create(owner, { kind: "login", label: "Odd", hints: "", botIds: [bot], expiresAt: null, website: SITE, username: USERNAME, password: 'Fixture "odd" <pass>&\\7' });
  await f.fill.fill("s1", f.access(), { item_id: odd.id }, f.call);
  const escaped = "Fixture &quot;odd&quot; &lt;pass&gt;&amp;\\7";
  expect(textOf(f.fill.scrub("s1", { content: [{ type: "text", text: `${JSON.stringify({ password: 'Fixture "odd" <pass>&\\7' })} ${escaped}` }] }))).toBe('{"password":"[redacted]"} [redacted]');

  // Cut to 40 characters afterwards, no part of the password is left over.
  const long = { content: [{ type: "text", text: `${"x".repeat(30)}${PASSWORD}${"y".repeat(100)}` }] };
  const cut = textOf(shapeBrowserToolResult(f.fill.scrub("s1", { content: [{ type: "text", text: `${"x".repeat(30)}Fixture "odd" <pass>&\\7${"y".repeat(100)}` }] }), { budget: 40 }) as BrowserToolResult);
  expect(cut).toContain("[redacted]");
  expect(cut).not.toContain("Fixture");
  expect(f.fill.scrub("s2", long)).toBe(long);
});

it("keeps the guard across an Atomic restart, when the password is no longer known, until the browser is closed", async () => {
  const f = fixture();
  await f.fill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
  const restarted = new VaultFill(() => f.file);
  expect(restarted.tainted("s1")).toBe(true);
  for (const name of ["agent_browser_snapshot", "agent_browser_screenshot", "agent_browser_eval", "agent_browser_get_text"]) expect(restarted.before("s1", name, {}), name).toHaveProperty("refuse");
  expect(textOf(await restarted.fill("s1", f.access(), { item_id: f.login.id }, f.call))).toMatch(/before Atomic restarted/);
  expect(restarted.before("s1", "agent_browser_close", {})).toEqual({ args: {} });
  restarted.clear("s1");
  expect(restarted.tainted("s1")).toBe(false);
  expect(JSON.parse(readFileSync(f.file, "utf8"))).toEqual([]);
});

it("advertises the fill tool beside the engine's own", () => {
  const list = withVaultFillTool({ tools: [{ name: "agent_browser_open" }] }) as { tools: { name: string }[] };
  expect(list.tools.map((tool) => tool.name)).toEqual(["agent_browser_open", VAULT_FILL_TOOL]);
  expect(withVaultFillTool(null)).toBeNull();
});

it("takes no transcript preview frame from a browser that holds a filled password", async () => {
  const f = fixture();
  const runtime = new BrowserRuntime();
  await expect(runtime.frame("s1", async () => "frame")).resolves.toBe("frame");
  await runtime.vaultFill.fill("s1", f.access(), { item_id: f.login.id }, f.call);
  expect(() => runtime.frame("s1", async () => "frame")).toThrow(/Preview frames are paused/);
  await expect(runtime.frame("s2", async () => "frame")).resolves.toBe("frame");
});
