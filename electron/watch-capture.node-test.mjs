import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { captureRect, captureWatchFrame, isMainFrameSender, WATCH_FRAME_LONG_EDGE } from "./watch-capture.mjs";

const require = createRequire(import.meta.url);
const lo = require("./local-origin.cjs");
const here = dirname(fileURLToPath(import.meta.url));

function fakeImage(width, height, calls) {
  return {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: (to) => {
      calls.push(["resize", to]);
      const scale = to.width ? to.width / width : to.height / height;
      return fakeImage(Math.round(width * scale), Math.round(height * scale), calls);
    },
    toJPEG: (quality) => {
      calls.push(["jpeg", quality]);
      return Buffer.from("jpeg");
    },
  };
}

function page({ url = "http://127.0.0.1:8799/", child = null, zoom = 1, image = [1280, 720] } = {}) {
  const calls = [];
  const mainFrame = { url };
  const sender = {
    mainFrame,
    getURL: () => url,
    getZoomFactor: () => zoom,
    capturePage: async (rect) => {
      calls.push(["capture", rect]);
      return fakeImage(image[0], image[1], calls);
    },
  };
  return { event: { sender, senderFrame: child ?? mainFrame }, calls };
}

const handler = () => lo.localOnly("watch:captureFrame", (event, rect) => captureWatchFrame(event, rect));
const RECT = { x: 24, y: 24, width: 640, height: 360 };

test("A16: the YouTube child frame is refused before any capture", async () => {
  lo.setLocalOrigin("http://127.0.0.1:8799");
  for (const url of ["https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", "https://www.youtube.com/embed/dQw4w9WgXcQ"]) {
    const { event, calls } = page({ child: { url } });
    assert.throws(() => handler()(event, RECT), /watch:captureFrame is only available while using the local server/);
    assert.deepEqual(calls, []);
  }
});

test("a child frame on the local origin is refused too", async () => {
  lo.setLocalOrigin("http://127.0.0.1:8799");
  const { event, calls } = page({ child: { url: "http://127.0.0.1:8799/frame" } });
  assert.throws(() => handler()(event, RECT), /only available while using the local server/);
  assert.deepEqual(calls, []);
  assert.equal(isMainFrameSender({ sender: {}, senderFrame: {} }), false);
  assert.equal(isMainFrameSender({}), false);
});

test("a remote server's page is refused", () => {
  lo.setLocalOrigin("http://127.0.0.1:8799");
  const { event, calls } = page({ url: "https://mini.example/" });
  assert.throws(() => handler()(event, RECT), /only available while using the local server/);
  assert.deepEqual(calls, []);
});

test("the local page gets the player rectangle as a 768 px JPEG", async () => {
  lo.setLocalOrigin("http://127.0.0.1:8799");
  const { event, calls } = page({ zoom: 1.25, image: [1600, 900] });
  const frame = await handler()(event, RECT);
  assert.deepEqual(calls[0], ["capture", { x: 30, y: 30, width: 800, height: 450 }]);
  assert.deepEqual(calls[1], ["resize", { width: WATCH_FRAME_LONG_EDGE }]);
  assert.deepEqual(calls[2], ["jpeg", 80]);
  assert.equal(frame.width, 768);
  assert.equal(frame.height, 432);
  assert.match(frame.dataUrl, /^data:image\/jpeg;base64,/);
});

test("a small frame is not upscaled and an empty one gives null", async () => {
  lo.setLocalOrigin("http://127.0.0.1:8799");
  const small = page({ image: [640, 360] });
  assert.equal((await handler()(small.event, RECT)).width, 640);
  assert.equal(small.calls.some(([name]) => name === "resize"), false);
  const empty = page({ image: [0, 0] });
  assert.equal(await handler()(empty.event, RECT), null);
});

test("captureRect refuses rectangles that are not usable", () => {
  assert.deepEqual(captureRect({ x: -5, y: 2.4, width: 100, height: 50 }), { x: 0, y: 2, width: 100, height: 50 });
  for (const bad of [null, "rect", { x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: Number.NaN, height: 50 }, { x: 0, y: 0, width: 100_000, height: 50 }, { x: 0, y: 0, width: "100", height: 50 }]) {
    assert.equal(captureRect(bad), null);
  }
});

test("main.mjs registers watch:captureFrame behind localOnly and the preload exposes only the Watch-Along calls", () => {
  const main = readFileSync(join(here, "main.mjs"), "utf8");
  assert.match(main, /ipcMain\.handle\("watch:captureFrame", localOnly\("watch:captureFrame", /);
  const preload = readFileSync(join(here, "preload.cjs"), "utf8");
  assert.deepEqual([...new Set(preload.match(/"watch:[A-Za-z]+"/g))], [
    '"watch:captureFrame"', '"watch:audioSupport"', '"watch:audioStart"', '"watch:audioStop"', '"watch:audio"', '"watch:audioOpenPrivacy"',
  ]);
});
