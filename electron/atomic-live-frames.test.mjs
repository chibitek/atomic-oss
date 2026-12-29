// Atomic Live's change gate (electron/atomic-live-frames.mjs): only "the screen
// changed" leaves the sampler, and a blinking caret is not a change.
import { describe, expect, it } from "vitest";
import { createChangeGate, gridChanged, lumaGrid } from "./atomic-live-frames.mjs";

function bitmap(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [b, g, r] = paint(x, y);
      const at = (y * width + x) * 4;
      data[at] = b; data[at + 1] = g; data[at + 2] = r; data[at + 3] = 255;
    }
  }
  return data;
}

const gray = (value) => () => [value, value, value];

describe("lumaGrid", () => {
  it("averages brightness per cell", () => {
    const grid = lumaGrid(bitmap(32, 20, (x) => (x < 16 ? [0, 0, 0] : [255, 255, 255])), 32, 20, { columns: 2, rows: 1 });
    expect(Array.from(grid).map(Math.round)).toEqual([0, 255]);
  });

  it("reads BGRA by default and RGBA on request", () => {
    const red = bitmap(4, 4, () => [0, 0, 255]);
    const bgra = lumaGrid(red, 4, 4, { columns: 1, rows: 1 })[0];
    const rgba = lumaGrid(red, 4, 4, { columns: 1, rows: 1, order: "rgba" })[0];
    expect(Math.round(bgra)).toBe(Math.round(0.299 * 255));
    expect(Math.round(rgba)).toBe(Math.round(0.114 * 255));
  });

  it("returns a dark grid for a bad bitmap instead of throwing", () => {
    expect(Array.from(lumaGrid(new Uint8Array(3), 10, 10, { columns: 2, rows: 2 }))).toEqual([0, 0, 0, 0]);
  });
});

describe("gridChanged and the change gate", () => {
  const W = 64;
  const H = 40;
  const still = lumaGrid(bitmap(W, H, gray(120)), W, H);

  it("ignores a caret-sized change", () => {
    const caret = lumaGrid(bitmap(W, H, (x, y) => (x < 4 && y < 4 ? [255, 255, 255] : [120, 120, 120])), W, H);
    expect(gridChanged(still, caret)).toBe(false);
  });

  it("notices a page that scrolled or a window that opened", () => {
    const opened = lumaGrid(bitmap(W, H, (x) => (x < W / 2 ? [240, 240, 240] : [120, 120, 120])), W, H);
    expect(gridChanged(still, opened)).toBe(true);
  });

  it("gates: the first frame and a still screen are not changes", () => {
    const gate = createChangeGate();
    expect(gate.push(still)).toBe(false);
    expect(gate.push(still)).toBe(false);
    const dark = lumaGrid(bitmap(W, H, gray(10)), W, H);
    expect(gate.push(dark)).toBe(true);
    expect(gate.push(dark)).toBe(false);
    gate.reset();
    expect(gate.push(still)).toBe(false);
  });
});
