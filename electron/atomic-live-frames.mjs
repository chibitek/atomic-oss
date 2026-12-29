// Atomic Live's change gate (docs/atomic-live.md). The main process samples a tiny
// thumbnail of the screen and keeps only a coarse brightness grid; a session
// learns "the screen changed", never what is on it. No frame leaves this
// computer and nothing is written to disk. Pure, unit-tested in
// electron/atomic-live-frames.test.mjs. The change-gated frame idea is adapted from
// Freefall (github.com/walidboulanouar/freefall, MIT License; see NOTICE).

export const GRID_COLUMNS = 16;
export const GRID_ROWS = 10;
/** A cell whose mean brightness moved this much (0 to 255) changed. */
export const CELL_DELTA = 10;
/** This many changed cells make a changed screen (a blinking caret is one). */
export const MIN_CHANGED_CELLS = 2;

/**
 * Mean brightness per grid cell of a 32-bit bitmap. Electron's
 * NativeImage.toBitmap() is BGRA; RGBA gives the same brightness within a
 * rounding step because the weights for red and blue only swap.
 * @param {Uint8Array} bitmap
 * @param {number} width
 * @param {number} height
 * @param {{ columns?: number, rows?: number, order?: "bgra" | "rgba" }} [options]
 * @returns {Float32Array}
 */
export function lumaGrid(bitmap, width, height, options = {}) {
  const columns = options.columns ?? GRID_COLUMNS;
  const rows = options.rows ?? GRID_ROWS;
  const bgra = (options.order ?? "bgra") === "bgra";
  const grid = new Float32Array(columns * rows);
  if (!(width > 0 && height > 0) || bitmap.length < width * height * 4) return grid;
  const counts = new Uint32Array(columns * rows);
  for (let y = 0; y < height; y++) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / height));
    for (let x = 0; x < width; x++) {
      const column = Math.min(columns - 1, Math.floor((x * columns) / width));
      const offset = (y * width + x) * 4;
      const red = bitmap[bgra ? offset + 2 : offset];
      const green = bitmap[offset + 1];
      const blue = bitmap[bgra ? offset : offset + 2];
      const cell = row * columns + column;
      grid[cell] += 0.299 * red + 0.587 * green + 0.114 * blue;
      counts[cell]++;
    }
  }
  for (let cell = 0; cell < grid.length; cell++) if (counts[cell] > 0) grid[cell] /= counts[cell];
  return grid;
}

/**
 * @param {Float32Array} previous
 * @param {Float32Array} next
 * @param {{ cellDelta?: number, minCells?: number }} [options]
 */
export function gridChanged(previous, next, options = {}) {
  if (previous.length !== next.length) return true;
  const cellDelta = options.cellDelta ?? CELL_DELTA;
  const minCells = options.minCells ?? MIN_CHANGED_CELLS;
  let changed = 0;
  for (let cell = 0; cell < next.length; cell++) {
    if (Math.abs(next[cell] - previous[cell]) >= cellDelta && ++changed >= minCells) return true;
  }
  return false;
}

/**
 * Remembers the last grid. push() is true only when the screen changed, so a
 * still screen costs nothing downstream.
 * @param {{ cellDelta?: number, minCells?: number }} [options]
 */
export function createChangeGate(options = {}) {
  /** @type {Float32Array | null} */
  let last = null;
  return {
    /** @param {Float32Array} grid */
    push(grid) {
      const changed = last !== null && gridChanged(last, grid, options);
      last = grid;
      return changed;
    },
    reset() {
      last = null;
    },
  };
}
