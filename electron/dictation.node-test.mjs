// electron/dictation.mjs against a fake helper on the real Unix socket: the
// token gate, config on hello, auto-correct relayed to the server with the
// opt-in, apps remembered without their text, and quit on disable.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createDictation, runPaths } from "./dictation.mjs";

// The helper is a macOS app on a Unix socket with POSIX modes (phase 1 is
// macOS only); Windows has neither, so the socket tests run off Windows.
const unixSocket = { skip: process.platform === "win32" && "macOS helper on a Unix socket" };

function fixture({ hipaa = false, cleanupText = "Hello there." } = {}) {
  // short path: a Unix socket path must stay under ~104 bytes
  const userData = mkdtempSync(join(tmpdir(), "omb-dict-"));
  const bundlePath = join(userData, "Atomic Dictation.app");
  mkdirSync(bundlePath);
  const requests = [];
  const launches = [];
  const states = [];
  const dictation = createDictation({
    userData,
    bundlePath,
    platform: "darwin",
    darwinRelease: "25.0.0",
    arch: "arm64",
    openExternal: async () => {},
    launch: (bundle, args) => launches.push({ bundle, args }),
    serverRequest: async (method, route, body) => {
      requests.push({ method, route, body });
      if (route === "/api/hipaa") return { ok: true, status: 200, body: { enabled: hipaa, source: hipaa ? "setting" : null, locked: false } };
      if (route === "/api/dictation/cleanup") return { ok: true, status: 200, body: { text: cleanupText, source: "apple-intelligence" } };
      return { ok: false, status: 404, body: null };
    },
    onState: (state) => states.push(state),
  });
  return { userData, dictation, requests, launches, states, cleanup: () => { dictation.stop(); rmSync(userData, { recursive: true, force: true }); } };
}

/** A stand-in for the Swift helper: connects, reads lines, sends lines. */
async function fakeHelper(socketPath, token) {
  const socket = connect(socketPath);
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  const received = [];
  let buffer = "";
  const waiters = [];
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const message = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      received.push(message);
      for (const waiter of waiters.splice(0)) waiter();
    }
  });
  const next = async (type) => {
    for (;;) {
      const found = received.find((m) => m.type === type);
      if (found) { received.splice(received.indexOf(found), 1); return found; }
      await new Promise((resolve) => waiters.push(resolve));
    }
  };
  const send = (message) => socket.write(`${JSON.stringify({ token, ...message })}\n`);
  return { socket, next, send, received };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("off by default: nothing listens and nothing launches", () => {
  const f = fixture();
  try {
    f.dictation.start();
    assert.equal(f.launches.length, 0);
    assert.equal(f.dictation.state().settings.enabled, false);
    assert.equal(f.dictation.state().support, "ok");
  } finally {
    f.cleanup();
  }
});

test("turning it on launches the helper with a private socket and token", unixSocket, async () => {
  const f = fixture();
  try {
    await f.dictation.set({ enabled: true });
    const paths = runPaths(f.userData);
    assert.equal(f.launches.length, 1);
    assert.deepEqual(f.launches[0].args, ["--socket", paths.socket, "--token-file", paths.token]);
    assert.equal(statSync(paths.dir).mode & 0o777, 0o700);
    assert.equal(statSync(paths.token).mode & 0o777, 0o600);
    const saved = JSON.parse(readFileSync(join(f.userData, "dictation.json"), "utf8"));
    assert.equal(saved.enabled, true);
  } finally {
    f.cleanup();
  }
});

test("the helper gets its config on hello; wrong-token messages are ignored", unixSocket, async () => {
  const f = fixture({ hipaa: true });
  try {
    await f.dictation.set({ enabled: true, shortcut: "Ctrl+Alt+K" });
    await settle();
    const paths = runPaths(f.userData);
    const token = readFileSync(paths.token, "utf8").trim();
    f.dictation.setStrings({ listening: "Escuchando…", bogus: "x" });
    const helper = await fakeHelper(paths.socket, token);
    helper.send({ type: "hello", version: "0.1.125" });
    const config = (await helper.next("config")).config;
    assert.equal(config.enabled, true);
    assert.equal(config.hipaa, true);
    assert.deepEqual(config.hotkey, { kind: "chord", keyCode: 40, modifiers: ["control", "option"] });
    assert.deepEqual(config.strings, { listening: "Escuchando…" });

    helper.socket.write(`${JSON.stringify({ type: "status", token: "wrong", phase: "recording", permissions: {} })}\n`);
    helper.send({ type: "status", phase: "idle", permissions: { microphone: "granted", accessibility: "denied" }, engine: { active: "apple" }, hotkey: { registered: true } });
    await settle();
    const state = f.dictation.state();
    assert.equal(state.connected, true);
    assert.equal(state.helperVersion, "0.1.125");
    assert.equal(state.status.phase, "idle");
    assert.equal(state.status.permissions.accessibility, "denied");
    helper.socket.destroy();
  } finally {
    f.cleanup();
  }
});

test("auto-correct goes to the server with the opt-in; takes remember the app, never the words", unixSocket, async () => {
  const f = fixture();
  try {
    await f.dictation.set({ enabled: true, useSubscriptions: true });
    await settle();
    const paths = runPaths(f.userData);
    const helper = await fakeHelper(paths.socket, readFileSync(paths.token, "utf8").trim());
    helper.send({ type: "cleanup", id: "c1", text: "hello there", context: ["One.", "Two.", "Three."], app: { bundleId: "com.apple.mail", name: "Mail" } });
    const reply = await helper.next("cleanupResult");
    assert.deepEqual(reply, { type: "cleanupResult", token: reply.token, id: "c1", text: "Hello there.", source: "apple-intelligence" });
    const request = f.requests.find((r) => r.route === "/api/dictation/cleanup");
    assert.deepEqual(request.body, { text: "hello there", context: ["Two.", "Three."], app: { bundleId: "com.apple.mail", name: "Mail" }, allowSubscriptions: true });

    helper.send({ type: "take", app: { bundleId: "com.apple.mail", name: "Mail" }, characters: 12, method: "accessibility" });
    await settle();
    const saved = readFileSync(join(f.userData, "dictation.json"), "utf8");
    assert.deepEqual(JSON.parse(saved).recentApps, [{ bundleId: "com.apple.mail", name: "Mail" }]);
    assert.equal(saved.includes("hello"), false);

    await f.dictation.set({ autoCorrect: false });
    helper.send({ type: "cleanup", id: "c2", text: "hello again" });
    assert.deepEqual((await helper.next("cleanupResult")).text, null);

    await f.dictation.set({ enabled: false });
    assert.equal((await helper.next("quit")).type, "quit");
    helper.socket.destroy();
  } finally {
    f.cleanup();
  }
});

test("a too-long data path falls back to a short socket path", () => {
  const long = join(tmpdir(), "x".repeat(120));
  assert.ok(runPaths(long).socket.length < 104);
});

test("corrupt preferences are not silently replaced with defaults", () => {
  const userData = mkdtempSync(join(tmpdir(), "omb-dict-"));
  try {
    const file = join(userData, "dictation.json");
    writeFileSync(file, "{not json");
    assert.throws(() => createDictation({ userData, bundlePath: join(userData, "missing.app"),
      openExternal: async () => {}, serverRequest: async () => ({ ok: false }) }), /left untouched/);
    assert.equal(readFileSync(file, "utf8"), "{not json");
  } finally { rmSync(userData, { recursive: true, force: true }); }
});
