// The per-message image cap: this gate is the client half of the server's
// turn admission (server/turn-images.ts, TURN_IMAGE_MAX_COUNT). Without it a
// message with too many screenshots composed quietly and only failed on Send.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImageAttachment } from "./composer-attachments";
import {
  createComposerImageUploader,
  IMAGE_MAX_COUNT,
  imageAttachmentCount,
  tooManyImagesMessage,
} from "./composer-image-upload";
import { appendDraftAttachments, currentDraftAttachments } from "./drafts";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

function imageAttachment(id: string): ImageAttachment {
  return {
    kind: "image",
    id,
    path: `/private/attachments/${id}.png`,
    name: `${id}.png`,
    size: 3,
    mime: "image/png",
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: memoryStorage() });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("imageAttachmentCount", () => {
  it("counts image chips and ignores pasted text and files", () => {
    expect(imageAttachmentCount([])).toBe(0);
    expect(imageAttachmentCount([
      imageAttachment("a"),
      { kind: "paste", id: "p", text: "log", size: 3, lines: 1 },
      { kind: "file", id: "f", path: "/tmp/notes.txt", name: "notes.txt", size: 5 },
      imageAttachment("b"),
    ])).toBe(2);
  });
});

describe("composer image intake cap", () => {
  it("refuses an image once the draft already holds the cap, before any upload starts", async () => {
    const draftId = "bot:a:thread-a";
    for (let index = 0; index < IMAGE_MAX_COUNT; index += 1) {
      appendDraftAttachments(draftId, [imageAttachment(`kept-${index}`)]);
    }
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const uploadImage = createComposerImageUploader(draftId);
      const file = new File([new Uint8Array([1, 2, 3])], "fifth.png", { type: "image/png" });
      await expect(uploadImage(file)).rejects.toThrow(tooManyImagesMessage());
      expect(fetch).not.toHaveBeenCalled();
      expect(currentDraftAttachments(draftId)).toHaveLength(IMAGE_MAX_COUNT);
    } finally {
      fetch.mockRestore();
    }
  });

  it("names the cap in the refusal message", () => {
    expect(tooManyImagesMessage()).toContain(String(IMAGE_MAX_COUNT));
  });

  it("admits an image below the cap and keeps the completed chip in the draft", async () => {
    const draftId = "bot:b:thread-b";
    appendDraftAttachments(draftId, [imageAttachment("earlier")]);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      path: "/private/attachments/11111111-1111-4111-8111-111111111111.png",
      mime: "image/png",
      bytes: 3,
    }), { status: 201, headers: { "content-type": "application/json" } }));
    try {
      const uploadImage = createComposerImageUploader(draftId);
      const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
      // The uploader owns the chip in the keyed draft, so the intake loop
      // receives null and does not append a duplicate.
      await expect(uploadImage(file)).resolves.toBeNull();
      const chips = currentDraftAttachments(draftId);
      expect(chips).toHaveLength(2);
      expect(chips[1]).toMatchObject({
        kind: "image",
        path: "/private/attachments/11111111-1111-4111-8111-111111111111.png",
      });
    } finally {
      fetch.mockRestore();
    }
  });
});
