// Images in the editor chat: what can be sent, and how the transcript shows
// them. Pure, for the host, the webview bundle and the tests.

/** The Atomic composer's own limits (server/turn-images.ts, server/attachments.ts). */
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export const IMAGE_EXTENSIONS = Object.keys(MIME_BY_EXTENSION);

export interface ImageRef {
  id: string;
  name: string;
  mime: string;
  size?: number;
}

export function imageMime(nameOrMime: string): string | undefined {
  const value = nameOrMime.trim().toLowerCase();
  if (Object.values(MIME_BY_EXTENSION).includes(value)) return value;
  return MIME_BY_EXTENSION[/\.([a-z0-9]+)$/.exec(value)?.[1] ?? ""];
}

/** Why an image cannot be added to a message that already has `count` images; undefined when it can. */
export function imageRefusal(image: { name: string; mime: string; size: number }, count: number): string | undefined {
  if (!imageMime(image.mime)) return `${image.name} is not a PNG, JPEG, GIF or WebP image.`;
  if (image.size > MAX_IMAGE_BYTES) return `${image.name} is larger than ${MAX_IMAGE_BYTES / (1024 * 1024)} MB.`;
  if (image.size === 0) return `${image.name} is empty.`;
  if (count >= MAX_IMAGES) return `A message can carry up to ${MAX_IMAGES} images.`;
  return undefined;
}

/** The message text without the <attached-image … /> markup the image list already shows. */
export function stripImageTags(text: string): string {
  return text.replace(/<attached-image[\t ]+path="[^"\r\n]*"(?:[\t ]+name="[^"\r\n]*")?[\t ]*\/>/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function imageRefs(value: unknown): ImageRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { id, name, mime, size } = item as Record<string, unknown>;
    if (typeof id !== "string" || !/^[\w.-]+$/.test(id)) return [];
    const type = typeof mime === "string" ? imageMime(mime) : imageMime(id);
    if (!type) return [];
    return [{ id, name: typeof name === "string" && name.trim() ? name.trim() : id, mime: type, ...(typeof size === "number" ? { size } : {}) }];
  });
}

export function dataUrl(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}
