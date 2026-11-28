// Real avatar control + production routing, fictional provider, isolated browser.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { launchVerificationServer } from "./control-omb.ts";
import { mountPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv } from "./testing/control-omb-ui.ts";
import { closeBrowserSession } from "../server/browser-engine.ts";
import { makeFakeDriver } from "../server/testing/fake-driver.ts";
import { generateRoutedAvatar } from "../server/avatar-subscription.ts";
import { json, readBody } from "../server/harness/http.ts";
const fixture = await launchVerificationServer();
const sockets = mkdtempSync("/tmp/aa-");
let preview, browser;
try {
  const provider = await makeFakeDriver().driver.create({ instanceId: "image-fixture", displayName: "Test subscription", enabled: true, environment: {}, config: {} });
  provider.snapshot = async () => ({ state: "available", authenticated: true, billing: "subscription" });
  provider.generateImage = async () => "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  let received;
  preview = await mountPreview(fixture, { entry: "/src/testing/subscription-avatar.tsx", route: "/__avatar.html", title: "Avatar verification", logLevel: "error",
    extraRoutes: [
      { path: "/api/avatar-subscription", handler: (_req, res) => json(res, 200, { offered: true, available: true, label: "Test subscription" }) },
      { path: "/api/avatar-fixture", method: "POST", async handler(req, res) {
        received = await readBody(req);
        const image = await generateRoutedAvatar({}, [provider], { name: "Scout", title: "Research", description: "Finds evidence" }, received.prompt, received.source);
        json(res, 200, { dataUrl: `data:${image.mime};base64,${image.bytes.toString("base64")}` });
      } },
    ] });
  const { binary, chrome } = await ensureUiBrowser(process.env, line => console.error(line));
  const env = sessionEnv({ home: fixture.info.dataDir, session: "avatar", chrome });
  env.AGENT_BROWSER_SOCKET_DIR = sockets; browser = { binary, env };
  const command = async args => {
    const { stdout } = await promisify(execFile)(binary, [...args, "--json"], { env, timeout: 30_000 });
    const result = JSON.parse(stdout); assert.equal(result.success, true); return result.data;
  };
  const evaluate = async source => (await command(["eval", source])).result;
  const wait = async source => {
    const end = Date.now() + 30_000;
    while (!await evaluate(source)) { if (Date.now() > end) throw new Error("Avatar UI verification timed out."); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  await command(["open", preview.previewUrl]);
  await wait(`document.body.textContent.includes('No API key needed.')`);
  assert.equal(await evaluate(`document.body.textContent.includes('Paste API key')`), false);
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Generate avatar').click()`);
  await wait(`!!document.querySelector('img[alt="Generated fixture avatar"]')`);
  assert.equal(received.source, "subscription");
  await evaluate(`document.querySelector('input[type="checkbox"]').click()`);
  await wait(`!!document.querySelector('input[placeholder="Paste API key"]')`);
  console.log(JSON.stringify({ ok: true, checks: ["subscription shown without key form", "Generate returns raster", "explicit subscription source", "API connection is opt-in"] }));
} finally {
  if (browser) await closeBrowserSession(browser.binary, browser.env);
  await preview?.close(); await fixture.close(); rmSync(sockets, { recursive: true, force: true });
}
