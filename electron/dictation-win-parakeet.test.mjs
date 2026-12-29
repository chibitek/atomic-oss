// Atomic Dictation on Windows with the Parakeet engine
// (native/AtomicDictationWin, electron/dictation-model-win.mjs): engine
// choice and fallback to System.Speech, routing of a take, and the model
// download (pinned URLs, SHA-256 checked, nothing kept on a mismatch).
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MODEL_FILES, MODEL_REVISION, MODEL_TOTAL_BYTES, downloadModel, modelInstalled, modelUrl } from "./dictation-model-win.mjs";
import { createWindowsDictation, pickWindowsEngine, windowsEnginePath } from "./dictation-win.mjs";

function fakeProc() {
  const proc = new EventEmitter();
  proc.sent = [];
  proc.stdin = { writable: true, write: (line) => { proc.sent.push(JSON.parse(line)); return true; } };
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.kill = () => proc.emit("exit", 0);
  proc.say = (message) => proc.stdout.emit("data", `${JSON.stringify(message)}\n`);
  proc.types = () => proc.sent.map((m) => m.type);
  return proc;
}

function fakeShortcuts() {
  const held = new Map();
  return {
    held,
    register(a, cb) { if (held.has(a)) return false; held.set(a, cb); return true; },
    unregister(a) { held.delete(a); },
    press(a) { held.get(a)?.(); },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Sparse files with the manifest's sizes: "installed" for the fast check. */
function fakeModel(dir) {
  mkdirSync(dir, { recursive: true });
  for (const f of MODEL_FILES) {
    const file = path.join(dir, f.name);
    writeFileSync(file, "");
    truncateSync(file, f.size);
  }
}

describe("engine choice", () => {
  it("uses Parakeet only when the program and model are here, it is ready and has not failed", () => {
    const base = { enginePresent: true, modelReady: true, engineFailed: false, engineReady: true };
    expect(pickWindowsEngine(base)).toBe("parakeet");
    expect(pickWindowsEngine({ ...base, enginePresent: false })).toBe("windows");
    expect(pickWindowsEngine({ ...base, modelReady: false })).toBe("windows");
    expect(pickWindowsEngine({ ...base, engineFailed: true })).toBe("windows");
    expect(pickWindowsEngine({ ...base, engineReady: false })).toBe("windows");
  });

  it("finds the engine in Resources when packaged and in the cargo build in development", () => {
    expect(windowsEnginePath({ isPackaged: true, resourcesPath: "R", appPath: "A" })).toBe(path.join("R", "atomic-dictation", "atomic-dictation-win.exe"));
    expect(windowsEnginePath({ isPackaged: false, resourcesPath: "R", appPath: "A" })).toBe(path.join("A", "native", "AtomicDictationWin", "target", "release", "atomic-dictation-win.exe"));
  });
});

describe("Windows dictation with Parakeet", () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "atomic-dictation-pk-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup({ withEngine = true, withModel = true, fetch } = {}) {
    const script = path.join(dir, "atomic-dictation.ps1");
    writeFileSync(script, "# test\n");
    const enginePath = path.join(dir, "atomic-dictation-win.exe");
    if (withEngine) writeFileSync(enginePath, "");
    const modelDir = path.join(dir, "model");
    if (withModel) fakeModel(modelDir);
    const helper = fakeProc();
    const engines = [];
    const shortcuts = fakeShortcuts();
    let clock = 1_000;
    const dictation = createWindowsDictation({
      userData: dir,
      scriptPath: script,
      enginePath,
      modelDir,
      fetch,
      globalShortcut: shortcuts,
      openExternal: async () => {},
      writeClipboard: () => {},
      hud: { show: () => {}, hide: () => {} },
      spawnHelper: () => helper,
      spawnEngine: (exe, model) => { const p = fakeProc(); p.args = [exe, model]; engines.push(p); return p; },
      serverRequest: async () => ({ ok: true, status: 200, body: { enabled: false } }),
      windowsRelease: "10.0.22631",
      now: () => (clock += 1_000),
    });
    return { dictation, helper, engines, shortcuts, modelDir };
  }

  it("starts the engine with the model folder, and a take goes to Parakeet while the script still types", async () => {
    const { dictation, helper, engines, shortcuts, modelDir } = setup();
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    expect(engines).toHaveLength(1);
    expect(engines[0].args[1]).toBe(modelDir);
    // not ready yet: Windows' own engine
    expect(dictation._activeEngine()).toBe("windows");
    engines[0].say({ type: "hello", engine: "parakeet", version: "0.1.0" });
    expect(dictation._activeEngine()).toBe("parakeet");
    expect(dictation.state().status.engine).toMatchObject({ active: "parakeet", parakeet: { supported: true, installed: true } });

    helper.say({ type: "foreground", app: { bundleId: "notepad.exe", name: "Notepad" } });
    shortcuts.press("Control+D");
    expect(engines[0].types()).toContain("start");
    expect(helper.types()).not.toContain("start");
    engines[0].say({ type: "final", text: "Send the report today.", confidence: 1 });
    await flush(); await flush();
    const insert = helper.sent.find((m) => m.type === "insert");
    expect(insert?.text).toBe("Send the report today.");
    helper.say({ type: "inserted", id: insert.id });
    shortcuts.press("Control+D");
    expect(engines[0].types()).toContain("stop");

    await dictation.set({ enabled: false });
    expect(engines[0].types()).toContain("quit");
  });

  it("falls back to System.Speech when the engine cannot load the model", async () => {
    const { dictation, helper, engines, shortcuts } = setup();
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    engines[0].say({ type: "error", code: "engine-failed" });
    expect(dictation._activeEngine()).toBe("windows");
    expect(dictation.state().status.engine.parakeet.failed).toBe(true);
    expect(dictation.state().lastError).toBeNull();
    shortcuts.press("Control+D");
    expect(helper.types()).toContain("start");
  });

  it("falls back for the session when the engine crashes, ending a running take", async () => {
    const { dictation, helper, engines, shortcuts } = setup();
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    engines[0].say({ type: "hello", engine: "parakeet", version: "0.1.0" });
    shortcuts.press("Control+D");
    expect(dictation.state().status.phase).toBe("recording");
    engines[0].emit("exit", 1);
    await flush();
    expect(dictation._activeEngine()).toBe("windows");
    expect(dictation.state().status.phase).not.toBe("recording");
  });

  it("never starts the engine without the model, and offers the download", async () => {
    const { dictation, helper, engines } = setup({ withModel: false });
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    expect(engines).toHaveLength(0);
    expect(dictation.state().status.engine).toMatchObject({ active: "windows", parakeet: { supported: true, installed: false } });
  });

  it("without the engine program, Parakeet is unsupported and download refuses", async () => {
    const { dictation, helper } = setup({ withEngine: false, withModel: false });
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    expect(dictation.state().status.engine.parakeet.supported).toBe(false);
    expect(dictation.downloadEngine("parakeet")).toBe(false);
  });
});

describe("model download", () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "atomic-model-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("pins one Hugging Face revision for every file and totals about 670 MB", () => {
    for (const f of MODEL_FILES) expect(modelUrl(f.name)).toBe(`https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/${MODEL_REVISION}/${f.name}`);
    expect(MODEL_TOTAL_BYTES).toBeGreaterThan(660e6);
    expect(MODEL_TOTAL_BYTES).toBeLessThan(680e6);
  });

  it("deletes a file whose hash does not match and keeps nothing half-written", async () => {
    const seen = [];
    const fetch = async (url) => {
      seen.push(url);
      return { ok: true, body: (async function* () { yield Buffer.alloc(16, 1); })() };
    };
    const result = await downloadModel({ dir, fetch });
    expect(result).toMatchObject({ ok: false, code: "checksum-mismatch", file: "encoder.int8.onnx" });
    expect(seen).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
    expect(modelInstalled(dir)).toBe(false);
  });

  it("reports a failed request as download-failed", async () => {
    const result = await downloadModel({ dir, fetch: async () => ({ ok: false, status: 404 }) });
    expect(result).toMatchObject({ ok: false, code: "download-failed" });
    const offline = await downloadModel({ dir, fetch: async () => { throw new Error("offline"); } });
    expect(offline).toMatchObject({ ok: false, code: "download-failed" });
  });

  it("skips files already present with the right size", async () => {
    fakeModel(dir);
    let calls = 0;
    const progress = [];
    const result = await downloadModel({ dir, fetch: async () => { calls += 1; return { ok: false }; }, onProgress: (p) => progress.push(p) });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(0);
    expect(progress[0]).toEqual({ received: MODEL_TOTAL_BYTES, total: MODEL_TOTAL_BYTES });
    expect(existsSync(path.join(dir, "tokens.txt"))).toBe(true);
  });
});
