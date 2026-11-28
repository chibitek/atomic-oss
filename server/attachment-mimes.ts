/** Accepted upload mimes and the extensions stored on disk for them. */

/** Mimes the endpoint accepts, mapped to the extension stored on disk.
 * Sniffing is not attempted — a lie here only changes the filename. */
export const IMAGE_MIMES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

/** Document and audio formats with a canonical stored extension. For these
 * the claimed mime determines the extension; the filename never does. Any
 * other type is accepted too (see extensionForFileMime) and is only ever
 * served back as an octet-stream download, never rendered. */
export const FILE_MIMES: Readonly<Record<string, string>> = {
  "audio/opus": ".opus",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/webm": ".webm",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/html": ".html",
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "application/json": ".json",
  "application/pdf": ".pdf",
  "application/rtf": ".rtf",
  "text/rtf": ".rtf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/vnd.oasis.opendocument.presentation": ".odp",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/x-m4v": ".m4v",
};

/** Stored extension for a file of any other type. */
export const OTHER_FILE_EXTENSION = ".bin";

/** Extensions the canonical maps own, plus the ones the file route serves
 * with a real content type. A sender's filename may not claim these for a
 * different mime, so bytes can never be disguised as a known format. */
const RESERVED_EXTENSIONS = new Set([
  ...Object.values(IMAGE_MIMES),
  ...Object.values(FILE_MIMES),
  ".jpeg",
  OTHER_FILE_EXTENSION,
]);

export function extensionForMime(mime: string | undefined): string | null {
  if (!mime) return null;
  return IMAGE_MIMES[mime.split(";")[0]!.trim().toLowerCase()] ?? null;
}

export function normalizedMime(mime: string | undefined): string | null {
  const value = mime?.split(";")[0]?.trim().toLowerCase();
  return value || null;
}

/** `type/subtype` with only token characters, else null. */
export function fileMime(mime: string | undefined): string | null {
  const value = normalizedMime(mime);
  return value && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(value) && value.length <= 127 ? value : null;
}

/** Canonical extension for a known mime. Any other type keeps the sender's
 * extension when it is short, plain and not reserved, else `.bin`. */
export function extensionForFileMime(mime: string | undefined, name = ""): string {
  const known = FILE_MIMES[normalizedMime(mime) ?? ""];
  if (known) return known;
  const extension = /\.([a-z0-9]{1,16})$/i.exec(name.trim())?.[0].toLowerCase();
  return extension && !RESERVED_EXTENSIONS.has(extension) ? extension : OTHER_FILE_EXTENSION;
}
