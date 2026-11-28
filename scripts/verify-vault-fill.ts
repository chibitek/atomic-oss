// Vault login fill against the real browser engine, in a disposable HOME.
//
//   OMB_VERIFY_BROWSER_BINARY=<agent-browser> OMB_VERIFY_BROWSER_CHROME=<chrome-headless-shell> \
//     node scripts/verify-vault-fill.ts
//
// Serves a sign-in page over HTTPS on 127.0.0.1 with a throwaway
// self-signed certificate, saves a fictional login in a temporary vault, and
// drives BrowserRuntime the way the bot route does. Prints one line per
// check and exits non-zero when any fails. Nothing here touches a real
// vault, a real site or the operator's browser profile.
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { agentBrowserIntegration } from "../server/browser-engine.ts";
import { BrowserRuntime } from "../server/browser-runtime.ts";
import { VaultStore } from "../server/vault/store.ts";

const binaryPath = process.env.OMB_VERIFY_BROWSER_BINARY;
const executablePath = process.env.OMB_VERIFY_BROWSER_CHROME;
if (!binaryPath || !executablePath) throw new Error("Set OMB_VERIFY_BROWSER_BINARY and OMB_VERIFY_BROWSER_CHROME to explicit installed binaries.");

const OWNER = "00000000-0000-4000-8000-000000000001";
const BOT = "00000000-0000-4000-8000-0000000000b1";
const OTHER_BOT = "00000000-0000-4000-8000-0000000000b2";
const USERNAME = "fixture.person@example.test";
// Fictional. The "&" and the space prove the URL-encoded forms are removed too.
const PASSWORD = "Fixture pass&word-7Qx!";

// The engine's socket path has a 103-byte limit, so the HOME stays short.
const home = mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "ovf-"));
mkdirSync(join(home, "tls"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
  "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", join(home, "tls", "key.pem"), "-out", join(home, "tls", "cert.pem")], { stdio: "ignore" });

const received: string[] = [];
const form = (extra = "", action = "/session", method = "post") => `<!doctype html><title>Sign in</title><h1>Sign in</h1>
<form action="${action}" method="${method}">
  <label>Email <input id="email" name="email" type="email" autocomplete="username"></label>
  <label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label>
  ${extra}
  <button id="show" type="button" onclick="const p=document.getElementById('password');p.type=p.type==='password'?'text':'password'">Show password</button>
  <button id="go" type="submit">Sign in</button>
</form>`;
const server = createServer({ key: readFileSync(join(home, "tls", "key.pem")), cert: readFileSync(join(home, "tls", "cert.pem")) }, (req, res) => {
  const url = new URL(req.url ?? "/", "https://localhost");
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (url.pathname === "/login") return res.end(form());
  if (url.pathname === "/login-get") return res.end(form("", "/session", "get"));
  if (url.pathname === "/signup") return res.end(form('<label>Repeat <input name="repeat" type="password"></label>'));
  if (url.pathname === "/cross") return res.end(form("", "https://elsewhere.example/collect"));
  if (url.pathname === "/framed") return res.end('<!doctype html><title>Framed</title><iframe src="/login" width="600" height="400"></iframe>');
  if (url.pathname === "/step1") return res.end('<!doctype html><title>Sign in</title><form action="/step2" method="get"><label>Email <input id="email" name="email" type="email" autocomplete="username"></label><button id="next" type="submit">Next</button></form>');
  if (url.pathname === "/step2") return res.end(`<!doctype html><title>Password</title><form action="/session" method="post"><input type="hidden" name="email" value="${url.searchParams.get("email") ?? ""}"><label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label><button id="go" type="submit">Sign in</button></form>`);
  if (url.pathname === "/other") return res.end('<!doctype html><title>Other</title><textarea id="notes"></textarea><p>Another page.</p>');
  if (url.pathname === "/session") {
    let body = url.search.slice(1);
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => { received.push(body); res.end(`<!doctype html><title>Home</title><p id="hello">Signed in as ${new URLSearchParams(body).get("email") ?? ""}</p>`); });
    return;
  }
  res.statusCode = 404; res.end("not found");
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const origin = `https://localhost:${(server.address() as AddressInfo).port}`;

const store = new VaultStore(join(home, "vault"), randomBytes(32));
const base = { kind: "login", hints: "", expiresAt: null, username: USERNAME, password: PASSWORD };
const login = store.create(OWNER, { ...base, label: "Fixture site", botIds: [BOT], website: origin });
const elsewhere = store.create(OWNER, { ...base, label: "Another site", botIds: [BOT], website: "https://elsewhere.example" });

const session = `vf${randomBytes(3).toString("hex")}`;
const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, AGENT_BROWSER_EXECUTABLE_PATH: executablePath };
const spec = agentBrowserIntegration({ binaryPath, session, encryptionKey: randomBytes(32).toString("hex"), persistent: false, env });
// As the server does before a turn: an empty managed config, and this HOME.
mkdirSync(dirname(spec.env.AGENT_BROWSER_CONFIG!), { recursive: true });
writeFileSync(spec.env.AGENT_BROWSER_CONFIG!, "{}\n");
spec.env.HOME = home;
// The fixture certificate is self-signed. Production never sets this.
spec.env.AGENT_BROWSER_IGNORE_HTTPS_ERRORS = "1";
const runtime = new BrowserRuntime();
runtime.vaultAccess = () => ({ store, ownerId: OWNER });

interface Result { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
const call = (name: string, args: Record<string, unknown> = {}, botId = BOT) =>
  runtime.agentRpc(session, spec, "tools/call", { name, arguments: args }, undefined, botId) as Promise<Result>;
const textOf = (result: Result) => (result.content ?? []).map((part) => part.text ?? "").join("\n");
const hasImage = (result: Result) => (result.content ?? []).some((part) => part.type === "image");
const leaks = (value: string) => [PASSWORD, encodeURIComponent(PASSWORD), encodeURI(PASSWORD), new URLSearchParams({ v: PASSWORD }).toString().slice(2)].some((form) => value.includes(form)) || /pass(?:%26|&)word-7Qx/.test(value);

let failed = 0;
function check(ok: boolean, what: string, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `\n     ${detail.slice(0, 400)}`}`);
  if (!ok) failed++;
}

try {
  const list = await runtime.agentRpc(session, spec, "tools/list", {}, undefined, BOT) as { tools: Array<{ name: string }> };
  check(list.tools.some((tool) => tool.name === "vault_fill_login"), "the browser tool list offers vault_fill_login");

  // Refusals that must leave the page untouched.
  await call("agent_browser_open", { url: `${origin}/login` });
  const notGranted = await call("vault_fill_login", { item_id: login.id }, OTHER_BOT);
  const wrongSite = await call("vault_fill_login", { item_id: elsewhere.id });
  check(notGranted.isError === true && /may not use that Vault login/.test(textOf(notGranted)) && textOf(notGranted) === textOf(wrongSite), "a bot without the grant and a login for another website get the same refusal", textOf(notGranted));
  await call("agent_browser_open", { url: `${origin}/signup` });
  const signup = await call("vault_fill_login", { item_id: login.id });
  check(signup.isError === true && /more than one password field/.test(textOf(signup)), "a form with two password fields is refused", textOf(signup));
  await call("agent_browser_open", { url: `${origin}/cross` });
  const cross = await call("vault_fill_login", { item_id: login.id });
  check(cross.isError === true && /different website/.test(textOf(cross)), "a form that posts to another website is refused", textOf(cross));
  await call("agent_browser_open", { url: `${origin}/framed` });
  const framed = await call("vault_fill_login", { item_id: login.id });
  check(framed.isError === true && /No sign-in field/.test(textOf(framed)), "a sign-in form inside a frame is not filled", textOf(framed));
  const beforeFill = await call("agent_browser_eval", { script: "1 + 1" });
  check(beforeFill.isError !== true, "before any fill, page JavaScript still works", textOf(beforeFill));

  // The fill.
  const opened = await call("agent_browser_open", { url: `${origin}/login` });
  check(opened.isError !== true, "opened the HTTPS sign-in page", textOf(opened));
  const filled = await call("vault_fill_login", { item_id: login.id });
  check(filled.isError !== true && /username and password/.test(textOf(filled)) && !leaks(textOf(filled)), "vault_fill_login fills both fields and its answer has no password", textOf(filled));

  // Every way to read it back.
  const snapshot = await call("agent_browser_snapshot", {});
  check(snapshot.isError !== true && textOf(snapshot).includes(USERNAME) && !leaks(textOf(snapshot)), "snapshot shows the username and not the password", textOf(snapshot));
  const evaluated = await call("agent_browser_eval", { script: "document.getElementById('password').value" });
  check(evaluated.isError === true && /JavaScript is off/.test(textOf(evaluated)), "page JavaScript is refused after a fill", textOf(evaluated));
  const copy = await call("agent_browser_press", { key: "Meta+c" });
  const cut = await call("agent_browser_press", { key: "Control+X" });
  check(/shortcuts are off/.test(textOf(copy)) && /shortcuts are off/.test(textOf(cut)), "copy and cut shortcuts are refused", textOf(copy));
  const oracle = await call("agent_browser_wait_for_selector", { selector: `input[value^="${PASSWORD[0]}"]`, timeoutMs: 1000 });
  check(oracle.isError === true && /match on a field's value are off/.test(textOf(oracle)), "a selector that tests the field's value is refused", textOf(oracle));
  const masked = await call("agent_browser_screenshot", {});
  check(masked.isError !== true && hasImage(masked), "a screenshot is returned while the password is masked", textOf(masked));
  const saved = await call("agent_browser_screenshot", { path: join(home, "bot-chosen.png") });
  let wrote = true;
  try { readFileSync(join(home, "bot-chosen.png")); } catch { wrote = false; }
  check(saved.isError !== true && !wrote, "a screenshot is not written to a path the bot chose");

  await call("agent_browser_click", { selector: "#show" });
  const shown = await call("agent_browser_screenshot", {});
  check(shown.isError === true && !hasImage(shown) && /Screenshot withheld/.test(textOf(shown)), "with the password shown as text, the screenshot is withheld", textOf(shown));
  const shownSnapshot = await call("agent_browser_snapshot", {});
  check(!leaks(textOf(shownSnapshot)) && textOf(shownSnapshot).includes("[redacted]"), "with the password shown as text, snapshot has it removed", textOf(shownSnapshot));
  const shownText = await call("agent_browser_get_text", { selector: "form" });
  check(!leaks(textOf(shownText)), "get_text has it removed", textOf(shownText));
  await call("agent_browser_click", { selector: "#show" });
  check(hasImage(await call("agent_browser_screenshot", {})), "hidden again, the screenshot comes back");

  // An edited password must never be shown: the field is emptied instead.
  await call("agent_browser_click", { selector: "#password" });
  await call("agent_browser_press", { key: "End" });
  for (let i = 0; i < 4; i++) await call("agent_browser_press", { key: "ArrowLeft" });
  const typedInto = await call("agent_browser_press", { key: "Z" });
  check(typedInto.isError === true && /Atomic emptied it/.test(textOf(typedInto)), "a key typed into the filled password field empties it", textOf(typedInto));
  await call("agent_browser_click", { selector: "#show" });
  const editedSnapshot = await call("agent_browser_snapshot", {});
  check(!/7Qx|Fixture pass|word-/.test(textOf(editedSnapshot)), "after an edit, Show password reveals nothing of the password", textOf(editedSnapshot));
  await call("agent_browser_click", { selector: "#show" });
  const own = await call("agent_browser_fill", { selector: "#password", text: "bot-chosen" });
  check(own.isError === true && /Atomic emptied it/.test(textOf(own)), "a value the bot types into the password field is emptied too", textOf(own));
  const refilled = await call("vault_fill_login", { item_id: login.id });
  check(refilled.isError !== true, "the login can be filled again", textOf(refilled));

  // While the password is shown as text, nothing can edit or probe it.
  await call("agent_browser_click", { selector: "#show" });
  const pressedShown = await call("agent_browser_press", { key: "Backspace" });
  const typedShown = await call("agent_browser_type", { selector: "#password", text: "Z" });
  const probedShown = await call("agent_browser_click", { selector: "text=Fixture" });
  check([pressedShown, typedShown, probedShown].every((result) => result.isError === true && /only looking and clicking work/.test(textOf(result))), "with the password shown, keys, typing and text selectors are refused", textOf(pressedShown));
  const stillWhole = await call("agent_browser_snapshot", {});
  check(!leaks(textOf(stillWhole)) && textOf(stillWhole).includes("[redacted]") && !/7Qx/.test(textOf(stillWhole)), "and the shown password is still removed whole from snapshot", textOf(stillWhole));
  await call("agent_browser_click", { selector: "#show" });

  // It really signs in.
  await call("agent_browser_click", { selector: "#go" });
  await call("agent_browser_wait_for_text", { text: "Signed in as" });
  const home1 = await call("agent_browser_get_text", { selector: "#hello" });
  const posted = new URLSearchParams(received.at(-1) ?? "");
  check(textOf(home1).includes(`Signed in as ${USERNAME}`) && posted.get("password") === PASSWORD && posted.get("email") === USERNAME, "the site received the exact username and password and signed in", textOf(home1));

  // A form that puts the password in the address.
  await call("agent_browser_open", { url: `${origin}/login-get` });
  await call("vault_fill_login", { item_id: login.id });
  await call("agent_browser_click", { selector: "#go" });
  await call("agent_browser_wait_for_text", { text: "Signed in as" });
  const address = await call("agent_browser_get_url", {});
  check(new URLSearchParams(received.at(-1) ?? "").get("password") === PASSWORD && !leaks(textOf(address)) && textOf(address).includes("[redacted]"), "a password that lands in the address is removed from get_url", textOf(address));

  // A sign-in split over two pages.
  await call("agent_browser_open", { url: `${origin}/step1` });
  const step1 = await call("vault_fill_login", { item_id: login.id });
  await call("agent_browser_click", { selector: "#next" });
  await call("agent_browser_wait_for_selector", { selector: "#password" });
  const step2 = await call("vault_fill_login", { item_id: login.id });
  await call("agent_browser_click", { selector: "#go" });
  await call("agent_browser_wait_for_text", { text: "Signed in as" });
  const twoStep = new URLSearchParams(received.at(-1) ?? "");
  check(/Filled the username\. Continue/.test(textOf(step1)) && /Filled the password/.test(textOf(step2)) && twoStep.get("email") === USERNAME && twoStep.get("password") === PASSWORD, "a two-page sign-in is filled one step at a time and signs in", `${textOf(step1)} | ${textOf(step2)}`);

  // The guard follows the browser to other pages, until the browser closes.
  await call("agent_browser_open", { url: `${origin}/other` });
  check(/JavaScript is off/.test(textOf(await call("agent_browser_eval", { script: "1 + 1" }))), "on another page, page JavaScript stays off");
  await call("agent_browser_close", {});
  await call("agent_browser_open", { url: `${origin}/other` });
  const after = await call("agent_browser_eval", { script: "1 + 1" });
  check(after.isError !== true, "after the browser is closed and reopened, page JavaScript works again", textOf(after));
} catch (error) {
  check(false, "the run finished without an exception", error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await runtime.closeAll().catch(() => undefined);
  await promisify(execFile)(binaryPath, ["close", "--all"], { env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH }, timeout: 15_000 }).catch(() => undefined);
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(home, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} check(s) failed` : "\nvault fill: all checks passed");
process.exit(failed ? 1 : 0);
