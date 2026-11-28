// Watch-Along frame grab (docs/chibitek/watch-along/spec.md, "Frames"). The
// YouTube player is a cross-origin iframe, so the page cannot read its
// pixels; the main process grabs the player rectangle from Atomic's own
// window with capturePage, which needs no Screen Recording permission.
//
// main.mjs registers this behind localOnly("watch:captureFrame"), which
// refuses any frame not on the local origin. The YouTube child frame is on
// another origin and gets no preload, and this module refuses every child
// frame as well, so only Atomic's own top-level page can ask (acceptance A16).

/** Long edge of the frame sent with pause and ask (spec, "Cost controls"). */
export const WATCH_FRAME_LONG_EDGE = 768;
export const WATCH_FRAME_JPEG_QUALITY = 80;

/** True only for the top-level frame of the sending WebContents. */
export function isMainFrameSender(event) {
  const frame = event?.senderFrame;
  const main = event?.sender?.mainFrame;
  return Boolean(frame && main && frame === main);
}

/** A whole-pixel rectangle inside the page, from untrusted renderer input,
 * scaled by the page zoom; null when it is not a usable rectangle. */
export function captureRect(rect, zoomFactor = 1) {
  if (!rect || typeof rect !== "object") return null;
  const values = [rect.x, rect.y, rect.width, rect.height];
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const zoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  const width = Math.round(rect.width * zoom);
  const height = Math.round(rect.height * zoom);
  if (width < 16 || height < 16 || width > 16_384 || height > 16_384) return null;
  return { x, y, width, height };
}

/** The frame as a JPEG data URL with its long edge at most 768 px, or null
 * when the window gave an empty image. */
export async function captureWatchFrame(event, rect) {
  if (!isMainFrameSender(event)) throw new Error("watch:captureFrame answers only Atomic's own page");
  const contents = event.sender;
  const area = captureRect(rect, typeof contents.getZoomFactor === "function" ? contents.getZoomFactor() : 1);
  if (!area) throw new Error("watch:captureFrame needs the player's rectangle");
  let image = await contents.capturePage(area);
  if (image.isEmpty()) return null;
  const size = image.getSize();
  if (Math.max(size.width, size.height) > WATCH_FRAME_LONG_EDGE) {
    image = size.width >= size.height ? image.resize({ width: WATCH_FRAME_LONG_EDGE }) : image.resize({ height: WATCH_FRAME_LONG_EDGE });
  }
  const { width, height } = image.getSize();
  return { dataUrl: `data:image/jpeg;base64,${image.toJPEG(WATCH_FRAME_JPEG_QUALITY).toString("base64")}`, width, height };
}
