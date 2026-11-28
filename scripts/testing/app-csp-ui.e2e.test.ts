// App Content-Security-Policy regression, Atomic Engineering, 2026-11-22.
// Run: pnpm exec vitest run scripts/testing/app-csp-ui.e2e.test.ts
// Builds the UI to a temporary folder, serves that build in front of the
// disposable fixture, and drives it in Chromium. Never the live app.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { build } from "vite";
import { waitForExit } from "../../server/testing/cleanup.ts";
import { APP_CSP } from "../../shared/app-csp.ts";
import { runControlOmb } from "../control-omb.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json" };
const REPLY = [
  "Here is **the answer** with math $a^2 + b^2 = c^2$.",
  "```ts\nconst answer: number = 42;\n```",
  "```mermaid\ngraph TD\n  Start --> Finish\n```",
].join("\n\n");

/** The built bundle on its own origin, with /api forwarded to the fixture:
 * the shape the desktop app and a self-hosted server both serve. */
function serveBuild(dir: string, api: string): Promise<Server> {
  const server = createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0]!;
    if (pathname.startsWith("/api") || pathname.startsWith("/.well-known")) {
      const upstream = request(new URL(req.url!, api), { method: req.method, headers: { ...req.headers, host: new URL(api).host } }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on("error", () => { res.writeHead(502).end(); });
      req.pipe(upstream);
      return;
    }
    const file = join(dir, normalize(pathname).replace(/^(\.\.[/\\])+/, ""));
    let body: Buffer, type = MIME[extname(file)] ?? "application/octet-stream";
    try { body = readFileSync(file); } catch { body = readFileSync(join(dir, "index.html")); type = "text/html"; }
    res.writeHead(200, { "content-type": type }).end(body);
  });
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(server)));
}

it("ships a strict policy in the built UI that chat, code, diagrams and Settings run under without a violation", async () => {
  const dist = mkdtempSync(join(tmpdir(), "atomic-csp-"));
  let child: ChildProcess | undefined;
  let server: Server | undefined;
  try {
    await build({ root: ROOT, logLevel: "silent", build: { outDir: dist, emptyOutDir: true } });
    const html = readFileSync(join(dist, "index.html"), "utf8");
    expect(html.replaceAll("&#39;", "'")).toContain(`<meta http-equiv="Content-Security-Policy" content="${APP_CSP}">`);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);

    let stdout = "", stderr = "";
    let info: { ui: string; url: string; botId: string };
    const launcher = new URL("./control-omb-ui.ts", import.meta.url).href;
    const bootstrap = `import { launchUi } from ${JSON.stringify(launcher)};
      process.on('message', message => { if (message === 'stop') process.emit('SIGINT'); });
      try { await launchUi([]); } finally { process.disconnect(); }`;
    child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", bootstrap], {
      cwd: ROOT, env: { ...process.env, FAKE_CLAUDE_REPLIES: JSON.stringify([REPLY]) }, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    child.stdout!.on("data", chunk => { stdout += String(chunk); });
    child.stderr!.on("data", chunk => { stderr += String(chunk); });
    await expect.poll(() => {
      if (child!.exitCode !== null) throw new Error(stderr);
      try { info = JSON.parse(stdout); return Boolean(info.ui); } catch { return false; }
    }, { timeout: 180_000, interval: 250 }).toBe(true);
    const ui = (verb: string, ...args: string[]) => runControlOmb(["ui", verb, "--ui", info.ui, ...args]) as Promise<Record<string, unknown>>;
    const evaluate = async (js: string) => (await ui("eval", "--js", js)).result;

    server = await serveBuild(dist, info!.url);
    const address = server.address() as { port: number };
    const origin = `http://127.0.0.1:${address.port}`;
    await evaluate(`location.assign(${JSON.stringify(`${origin}/`)}); true`);
    await expect.poll(() => evaluate("location.origin + '|' + Boolean(document.querySelector('meta[http-equiv=Content-Security-Policy]'))"), { timeout: 30_000 }).toBe(`${origin}|true`);
    // Violations from here on; the ones during load are read from the console below.
    await evaluate("window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.effectiveDirective + ' ' + e.blockedURI)); true");
    const row = JSON.stringify(info!.botId);
    await expect.poll(() => evaluate(`(() => { const row = document.querySelector('[data-sidebar-conversation-row=${row}][data-conversation-kind="bot"], [data-sidebar-bot-row=${row}]'); if (!row) return false; row.click(); return true; })()`), { timeout: 60_000 }).toBe(true);

    await ui("type", "--name", "Message Pepper", "--text", "show me");
    await ui("press", "--keys", "Enter");
    await expect.poll(() => evaluate("Boolean(document.querySelector('pre.shiki')) + '|' + Boolean(document.querySelector('svg[id^=omb-mermaid-]')) + '|' + Boolean(document.querySelector('.katex'))"), { timeout: 60_000 }).toBe("true|true|true");
    // DOM clicks: on the built page a pointer click here is refused as covered by a fixed full-screen layer.
    const press = (role: string, name: string) => expect.poll(() => evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(role)})].find(e => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim() === ${JSON.stringify(name)}); if (!el) return false; el.click(); return true; })()`), { timeout: 10_000 }).toBe(true);
    await press("button", "You");
    await press("[role=menuitem]", "Settings");
    await expect.poll(async () => String((await ui("snapshot")).snapshot), { timeout: 15_000 }).toContain("Search settings");

    expect(await evaluate("window.__csp")).toEqual([]);
    const consoleText = JSON.stringify(await ui("console"));
    expect(consoleText).not.toMatch(/Content Security Policy/i);

    // The policy is live, not just present: an injected inline script must be refused.
    await evaluate("(() => { const s = document.createElement('script'); s.textContent = 'window.__inlineRan = true'; document.head.append(s); return true; })()");
    expect(await evaluate("String(window.__inlineRan) + '|' + window.__csp.length")).toBe("undefined|1");
  } finally {
    if (child?.connected) child.send("stop");
    await waitForExit(child, { graceMs: 30_000 });
    await new Promise((closed) => server ? server.close(closed) : closed(undefined));
    rmSync(dist, { recursive: true, force: true });
  }
}, 420_000);
