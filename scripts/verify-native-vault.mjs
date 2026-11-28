// Name: Native Vault verification. Author: Atomic Engineering. Date: 2026-10-26.
// Real settings and encrypted HTTP storage in a disposable fake-engine fixture.
// Run with Node 24: node --experimental-strip-types scripts/verify-native-vault.mjs
// No real keychain, personal credentials or user browser session is used.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { launchVerificationServer } from "./control-omb.ts";
import { mountPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv } from "./testing/control-omb-ui.ts";
import { closeBrowserSession } from "../server/browser-engine.ts";
import { createVaultRoutes } from "../server/vault/routes.ts";
import { VaultStore } from "../server/vault/store.ts";
import { json, readBody } from "../server/harness/http.ts";
const run = promisify(execFile);
const fixture = await launchVerificationServer();
const socketDirectory = mkdtempSync("/tmp/av-");
let preview, browser;
try {
  const directory = join(fixture.info.dataDir, "providers", "native-vault");
  const store = new VaultStore(directory, randomBytes(32));
  const ownerId = randomUUID();
  const route = createVaultRoutes({ store: () => store, owner: () => ownerId });
  preview = await mountPreview(fixture, { entry: "/src/testing/native-vault.tsx", route: "/__vault.html", title: "Isolated Vault verification",
    extraRoutes: [{ path: /^\/api\/vault(?:\/.*)?$/, async handler(req, res) {
      const url = new URL(req.url, fixture.info.url);
      await route({ req, res, url, path: url.pathname, method: req.method, auth: { kind: "loopback", scopes: ["admin"] }, json, readBody });
    } }], logLevel: "error" });
  const { binary, chrome } = await ensureUiBrowser(process.env, line => console.error(line));
  const env = sessionEnv({ home: fixture.info.dataDir, session: `vault-${new URL(fixture.info.url).port}`, chrome });
  env.AGENT_BROWSER_SOCKET_DIR = socketDirectory;
  browser = { binary, env };
  const command = async args => {
    const { stdout } = await run(binary, [...args, "--json"], { env, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    const result = JSON.parse(stdout);
    if (!result.success) throw new Error("Vault fixture browser action failed.");
    return result.data;
  };
  await command(["open", preview.previewUrl]);
  const execute = async source => (await command(["eval", source])).result;
  const wait = async source => {
    const end = Date.now() + 30_000;
    while (!(await execute(source))) {
      if (Date.now() > end) throw new Error("Vault UI fixture timed out.");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  const click = label => execute(`(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!button || button.disabled) throw new Error('Fixture button unavailable'); button.click(); })()`);
  const fill = (name, value) => execute(`(() => { const field = document.querySelector('[name="${name}"]'); if (!field) throw new Error('Fixture field unavailable'); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', {bubbles:true})); })()`);

    await wait(`!![...document.querySelectorAll('button')].find(b => b.textContent === 'New login' && !b.disabled)`);
    await click("New login");
    await wait(`!!document.querySelector('[name="password"]')`);
    await fill("label", "Example login"); await fill("website", "https://example.com");
    await fill("username", "alex@example.com"); await fill("password", "fictional-vault-ui-password");
    await click("Save");
    await wait(`!document.querySelector('form') && document.body.textContent.includes('Example login')`);
    const saved = await execute(`fetch('/api/vault').then(r=>r.text())`);
    assert.ok(!saved.includes("fictional-vault-ui-password"));
    const id = JSON.parse(saved).items[0].id;
    await execute(`document.querySelector('li button').click()`);
    await wait(`!!document.querySelector('[name="password"]')`);
    assert.equal(await execute(`document.querySelector('[name="password"]').value`), "");
    await fill("label", "Renamed example"); await click("Save");
    await wait(`!document.querySelector('form') && document.body.textContent.includes('Renamed example')`);
    await click("New API key");
    await wait(`!!document.querySelector('[name="secret"]')`);
    await fill("label", "Example API key"); await fill("origins", "https://api.example.com");
    await fill("secret", "fictional-original-key"); await click("Save");
    await wait(`!document.querySelector('form') && document.body.textContent.includes('Example API key')`);
    assert.ok(await execute(`document.body.textContent.includes('API key saved. Hidden for your privacy.')`));
    const keyId = store.list(ownerId).find(item => item.kind === "apiKey").id;
    const actor = { ownerId, botId: randomUUID(), destination: "https://api.example.com" };
    const openKey = async () => {
      await execute(`([...document.querySelectorAll('li button')].find(b => b.textContent.includes('Example API key'))).click()`);
      await wait(`!!document.querySelector('form')`);
      assert.ok(await execute(`document.body.textContent.includes('API key saved. Hidden for your privacy.')`));
      assert.equal(await execute(`document.querySelector('[name="secret"]')`), null);
    };
    await openKey();
    await fill("hints", "Unrelated edit"); await click("Save");
    await wait(`!document.querySelector('form')`);
    assert.equal(store.apiKeyFor(actor, keyId, Date.now()).secret, "fictional-original-key");
    await openKey(); await click("Replace API key");
    await wait(`!!document.querySelector('[name="secret"]')`);
    await fill("secret", "fictional-cancelled-key"); await click("Cancel replacement");
    await wait(`!document.querySelector('[name="secret"]')`);
    await click("Save"); await wait(`!document.querySelector('form')`);
    assert.equal(store.apiKeyFor(actor, keyId, Date.now()).secret, "fictional-original-key");
    await openKey(); await click("Replace API key");
    await wait(`!!document.querySelector('[name="secret"]')`);
    // A blank replacement still leaves the existing key in place.
    await click("Save"); await wait(`!document.querySelector('form')`);
    assert.equal(store.apiKeyFor(actor, keyId, Date.now()).secret, "fictional-original-key");
    await openKey(); await click("Replace API key");
    await wait(`!!document.querySelector('[name="secret"]')`);
    await fill("secret", "fictional-replacement-key");
    mkdirSync(join(directory, "write.lock"));
    await click("Save");
    await wait(`!!document.querySelector('[role="alert"]')`);
    assert.ok(await execute(`document.querySelector('[role="alert"]').textContent.includes('not saved')`));
    assert.ok(await execute(`!!document.querySelector('form') && !!document.querySelector('[name="secret"]')`));
    assert.equal(store.apiKeyFor(actor, keyId, Date.now()).secret, "fictional-original-key");
    rmSync(join(directory, "write.lock"), { recursive: true });
    await click("Save"); await wait(`!document.querySelector('form')`);
    assert.equal(store.apiKeyFor(actor, keyId, Date.now()).secret, "fictional-replacement-key");
    await openKey(); await click("Cancel"); await wait(`!document.querySelector('form')`);
    assert.ok(!(await execute(`fetch('/api/vault').then(r=>r.text())`)).includes("fictional-"));
    console.log(JSON.stringify({ ok: true, checks: ["saved key indicator after save and reopen", "unrelated edit preserves key", "cancel replacement preserves key", "blank replacement preserves key", "failed save stays open with error and original key", "explicit replacement persists", "no key in metadata"] }));
    await click("New contact");
    await wait(`!!document.querySelector('[name="origins"]')`);
    await fill("label", "Example contact"); await fill("origins", "https://example.com");
    await fill("name", "Alex Example"); await fill("email", "alex@example.com"); await click("Save");
    await wait(`!document.querySelector('form') && document.body.textContent.includes('Example contact')`);
    await click("New card");
    await wait(`!!document.querySelector('[name="number"]')`);
    await fill("label", "Example card"); await fill("origins", "https://example.com");
    await fill("number", "4242424242424242"); await fill("expiryMonth", "12"); await fill("expiryYear", "2099");
    await click("Save");
    await wait(`!document.querySelector('form') && document.body.textContent.includes('Example card')`);
    const listed = await execute(`fetch('/api/vault').then(r=>r.text())`);
    assert.equal(JSON.parse(listed).items.length, 4);
    assert.ok(!listed.includes("4242424242424242"));
    assert.ok(!listed.includes("fictional-vault-ui-password"));
    // Removal goes through the real confirmation dialog, with Cancel first.
    await execute(`document.querySelector('button[aria-label="Remove Renamed example"]').click()`);
    await wait(`!!document.querySelector('[role="alertdialog"]')`);
    await execute(`document.querySelector('[role="alertdialog"] button').click()`);
    await wait(`!document.querySelector('[role="alertdialog"]')`);
    assert.ok((await execute(`document.body.textContent`)).includes("Renamed example"));
    await execute(`document.querySelector('button[aria-label="Remove Renamed example"]').click()`);
    await wait(`!!document.querySelector('[role="alertdialog"]')`);
    await execute(`document.querySelector('[role="alertdialog"] button:last-of-type').click()`);
    await wait(`!document.body.textContent.includes('Renamed example')`);
    const after = JSON.parse(await execute(`fetch('/api/vault').then(r=>r.text())`));
    assert.ok(!after.items.some(item => item.id === id));
    console.log(JSON.stringify({ ok: true, checks: ["create login", "hidden saved password", "edit without secret read-back", "create contact", "create masked card", "confirmed removal"] }));

  const encrypted = readFileSync(join(directory, "vault.enc"), "utf8");
  assert.ok(!encrypted.includes("4242424242424242"));
  assert.ok(!encrypted.includes("alex@example.com"));
  console.log(JSON.stringify({ ok: true, encryptionAtRest: true, fixtureLog: fixture.info.logPath }));
} finally {
  if (browser) await closeBrowserSession(browser.binary, browser.env);
  await preview?.close();
  await fixture.close();
  rmSync(socketDirectory, { recursive: true, force: true });
}
