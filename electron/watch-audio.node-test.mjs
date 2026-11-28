import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { createWatchAudio, parseHelperLine, watchAudioSupport } from "./watch-audio.mjs";

const mainFrame = {};
const fromPage = { senderFrame: mainFrame, sender: { mainFrame } };
const fromChild = { senderFrame: {}, sender: { mainFrame } };

function harness({ support = "ok" } = {}) {
  const tempDir = mkdtempSync(path.join(tmpdir(), "watch-audio-test-"));
  const launches = [];
  const fifos = [];
  let pipe;
  let child;
  const audio = createWatchAudio({
    bundlePath: "/Applications/Atomic.app/Contents/Resources/Atomic Dictation.app",
    tempDir: () => tempDir,
    parentPid: 4242,
    support: () => support,
    makeFifo: async (file) => fifos.push(file),
    openPipe: () => (pipe = new PassThrough()),
    launch: (bundle, args, stdoutPath) => {
      launches.push({ bundle, args, stdoutPath });
      child = new EventEmitter();
      return child;
    },
  });
  const sent = [];
  return {
    audio, launches, fifos, sent, tempDir,
    send: (message) => sent.push(message),
    write: (text) => pipe.write(text),
    exit: () => child.emit("close", 0),
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  };
}

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

test("watchAudioSupport: Apple silicon on macOS 14.2 or later with the helper present", () => {
  const ok = { platform: "darwin", darwinRelease: "23.2.0", arch: "arm64", helperPresent: true };
  assert.equal(watchAudioSupport(ok), "ok");
  assert.equal(watchAudioSupport({ ...ok, darwinRelease: "25.0.0" }), "ok");
  assert.equal(watchAudioSupport({ ...ok, platform: "win32" }), "platform");
  assert.equal(watchAudioSupport({ ...ok, darwinRelease: "23.1.0" }), "os-too-old");
  assert.equal(watchAudioSupport({ ...ok, darwinRelease: "22.6.0" }), "os-too-old");
  assert.equal(watchAudioSupport({ ...ok, arch: "x64" }), "intel");
  assert.equal(watchAudioSupport({ ...ok, helperPresent: false }), "not-built");
});

test("parseHelperLine keeps known events and drops everything else", () => {
  assert.deepEqual(parseHelperLine('{"event":"started","engine":"apple"}'), { type: "started", engine: "apple" });
  assert.deepEqual(parseHelperLine('{"event":"heard"}'), { type: "heard" });
  assert.deepEqual(parseHelperLine('{"event":"final","text":" hi there ","startWallMs":1000.4,"endWallMs":2000.6}'), { type: "segment", text: "hi there", startWallMs: 1000, endWallMs: 2001 });
  assert.deepEqual(parseHelperLine('{"event":"error","reason":"model-missing"}'), { type: "end", reason: "model-missing" });
  assert.deepEqual(parseHelperLine('{"event":"error","reason":"something odd"}'), { type: "end", reason: "engine-failed" });
  for (const line of ["", "not json", "null", '{"event":"final","text":"","startWallMs":1,"endWallMs":2}', '{"event":"final","text":"x","startWallMs":3,"endWallMs":2}',
    `{"event":"final","text":"${"a".repeat(2_001)}","startWallMs":1,"endWallMs":2}`, '{"event":"other"}']) {
    assert.equal(parseHelperLine(line), null, line);
  }
});

test("starts the helper in watch-audio mode with Atomic's pid, through LaunchServices, reading a pipe", async () => {
  const h = harness();
  try {
    assert.equal(await h.audio.start(fromPage, h.send, { engine: "parakeet" }), "ok");
    assert.equal(h.launches.length, 1);
    const { bundle, args, stdoutPath } = h.launches[0];
    assert.match(bundle, /Atomic Dictation\.app$/);
    assert.deepEqual(args.slice(0, 3), ["--watch-audio", "--parent-pid", "4242"]);
    assert.equal(args[3], "--stop-file");
    assert.deepEqual(args.slice(5), ["--engine", "parakeet"]);
    assert.deepEqual(h.fifos, [stdoutPath]);
    assert.ok(!args.includes("--microphone"));

    h.write('{"event":"started","engine":"apple"}\n{"event":"heard"}\n{"event":"final","text":"hello",');
    h.write('"startWallMs":10,"endWallMs":20}\nnoise\n');
    await tick();
    assert.deepEqual(h.sent, [{ type: "started", engine: "apple" }, { type: "heard" }, { type: "segment", text: "hello", startWallMs: 10, endWallMs: 20 }]);

    const stopPath = args[4];
    h.audio.stop();
    assert.equal(readFileSync(stopPath, "utf8"), "stop");
    h.write('{"event":"final","text":"late","startWallMs":30,"endWallMs":40}\n');
    await tick();
    assert.equal(h.sent.length, 3, "nothing arrives after stop");
  } finally {
    h.cleanup();
  }
});

test("reports the helper's own failure once, then ends", async () => {
  const h = harness();
  try {
    await h.audio.start(fromPage, h.send);
    h.write('{"event":"error","reason":"model-missing"}\n');
    await tick();
    h.exit();
    await tick(300);
    assert.deepEqual(h.sent, [{ type: "end", reason: "model-missing" }]);
  } finally {
    h.cleanup();
  }
});

test("says when the helper went away without a reason", async () => {
  const h = harness();
  try {
    await h.audio.start(fromPage, h.send);
    h.exit();
    await tick(300);
    assert.deepEqual(h.sent, [{ type: "end", reason: "helper-exited" }]);
  } finally {
    h.cleanup();
  }
});

test("a second start replaces the first, which is told so", async () => {
  const h = harness();
  try {
    const first = [];
    await h.audio.start(fromPage, (message) => first.push(message));
    await h.audio.start(fromPage, h.send);
    assert.deepEqual(first, [{ type: "end", reason: "replaced" }]);
    assert.equal(h.launches.length, 2);
  } finally {
    h.cleanup();
  }
});

test("refuses child frames and computers that cannot hear the player, starting nothing", async () => {
  const h = harness();
  try {
    await assert.rejects(h.audio.start(fromChild, h.send), /only Atomic's own page/);
    assert.equal(h.launches.length, 0);
  } finally {
    h.cleanup();
  }
  for (const support of ["platform", "intel", "os-too-old", "not-built"]) {
    const other = harness({ support });
    try {
      assert.equal(await other.audio.start(fromPage, other.send), support);
      assert.equal(other.launches.length, 0);
      assert.equal(existsSync(other.tempDir) && other.fifos.length, 0);
    } finally {
      other.cleanup();
    }
  }
});

test("main.mjs registers every watch audio channel behind localOnly", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  for (const channel of ["watch:audioSupport", "watch:audioStart", "watch:audioStop", "watch:audioOpenPrivacy"]) {
    assert.match(main, new RegExp(`ipcMain\\.handle\\("${channel}", localOnly\\("${channel}"`));
  }
});
