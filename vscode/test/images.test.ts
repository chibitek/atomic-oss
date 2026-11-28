import { describe, expect, it } from "vitest";

import { toViewMessages } from "../src/chat-model";
import { dataUrl, imageMime, imageRefs, imageRefusal, MAX_IMAGE_BYTES, MAX_IMAGES, stripImageTags } from "../src/images";

describe("images the editor sends", () => {
  it("accepts PNG, JPEG, GIF and WebP by type or file name", () => {
    expect(imageMime("image/png")).toBe("image/png");
    expect(imageMime("Shot.JPEG")).toBe("image/jpeg");
    expect(imageMime("a.webp")).toBe("image/webp");
    expect(imageMime("image/svg+xml")).toBeUndefined();
    expect(imageMime("notes.txt")).toBeUndefined();
  });

  it("keeps Atomic's composer limits", () => {
    const ok = { name: "a.png", mime: "image/png", size: 1_000 };
    expect(imageRefusal(ok, 0)).toBeUndefined();
    expect(imageRefusal(ok, MAX_IMAGES)).toMatch(/up to 4 images/);
    expect(imageRefusal({ ...ok, size: MAX_IMAGE_BYTES + 1 }, 0)).toMatch(/larger than 10 MB/);
    expect(imageRefusal({ ...ok, size: 0 }, 0)).toMatch(/empty/);
    expect(imageRefusal({ ...ok, mime: "image/tiff" }, 0)).toMatch(/not a PNG/);
  });

  it("makes data URLs the webview's CSP allows", () => {
    expect(dataUrl("image/png", "AAAA")).toBe("data:image/png;base64,AAAA");
  });
});

describe("images in the transcript", () => {
  it("reads only well-formed image entries", () => {
    expect(imageRefs([
      { id: "a.png", name: "shot.png", mime: "image/png", size: 10 },
      { id: "b.jpg" },
      { id: "../etc/passwd", mime: "image/png" },
      { id: "c.svg", mime: "image/svg+xml" },
      "x",
    ])).toEqual([{ id: "a.png", name: "shot.png", mime: "image/png", size: 10 }, { id: "b.jpg", name: "b.jpg", mime: "image/jpeg" }]);
  });

  it("drops the attached-image markup from text the image list shows", () => {
    expect(stripImageTags(`What is this?\n\n<attached-image path="/a/x.png" name="x.png" />\n\n<attached-image path="/a/y.png" />`)).toBe("What is this?");
  });

  it("shows images on the person's and the bot's messages, including image-only ones", () => {
    const view = toViewMessages([
      { id: "u1", role: "user", text: `<attached-image path="/a/x.png" name="x.png" />`, images: [{ id: "x.png", name: "x.png", mime: "image/png" }] },
      { id: "b1", role: "bot", kind: "text", text: "", images: [{ id: "chart.png", mime: "image/png" }] },
    ], "Chibi");
    expect(view).toEqual([
      { id: "u1", role: "you", author: "You", text: "", markdown: true, images: [{ id: "x.png", name: "x.png", mime: "image/png" }] },
      { id: "b1", role: "bot", author: "Chibi", text: "", markdown: true, images: [{ id: "chart.png", name: "chart.png", mime: "image/png" }] },
    ]);
  });
});

describe("internal messages", () => {
  it("hides a turn's digest, compaction and session dividers, and still times the turn to its end", () => {
    const view = toViewMessages([
      { id: "u1", role: "user", text: "go", at: 1_000 },
      { id: "t1", role: "bot", kind: "activity", tool: { name: "bash" }, at: 2_000 },
      { id: "r1", role: "bot", kind: "text", text: "Done", at: 10_000 },
      { id: "d1", role: "bot", kind: "digest", text: "[digest] · no tool activity observed in this turn · reply: Done", at: 12_000 },
      { id: "c1", role: "bot", kind: "compaction", text: "Summarized earlier messages" },
      { id: "s1", role: "bot", kind: "session-divider", text: "New session" },
    ], "Chibi");
    expect(view.map((message) => message.id)).toEqual(["u1", "t1", "r1"]);
    expect(view[1]!.durationMs).toBe(11_000);
  });
});
