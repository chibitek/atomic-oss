// A desktop-attached .zip arrives as <attached-file path="…zip" /> and
// nothing else, so a bot's first step was always a tool call to list it:
// one more model request over the whole context, and in Ask mode an
// approval card. The turn now carries the archive's file list instead,
// read from the zip's central directory only: no extraction, no file
// content, a bounded read.
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { attachmentTagCandidates } from "./turn-images.ts";

/** Entries named in one listing; the count and total always cover all. */
export const ZIP_LISTING_MAX_ENTRIES = 100;
/** Archives per message that get a listing. */
export const ZIP_LISTING_MAX_ARCHIVES = 3;
/** The central directory read is refused above this (a 5,000-entry archive
 * of short names is about 0.4 MB). */
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;
const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL_HEADER = 0x02014b50;
const FILE_TAG = /^<attached-file[\t ]+path="([^"\r\n]*)"(?:[\t ]+name="([^"\r\n]*)")?[\t ]*\/>$/;

export interface ZipEntry { name: string; size: number; directory: boolean }
export interface ZipListing { entries: ZipEntry[]; count: number; totalBytes: number }

/** The central directory of a zip file, or null when it is not a readable
 * zip within the bounds above. Reads the tail and the directory, nothing
 * else. */
export async function readZipListing(path: string, maxEntries = ZIP_LISTING_MAX_ENTRIES): Promise<ZipListing | null> {
  const file = await open(path, "r").catch(() => null);
  if (!file) return null;
  try {
    const { size } = await file.stat();
    if (size < 22) return null;
    const tailLength = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLength);
    await file.read(tail, 0, tailLength, size - tailLength);
    let eocd = -1;
    for (let at = tailLength - 22; at >= 0; at--) {
      if (tail.readUInt32LE(at) === EOCD) { eocd = at; break; }
    }
    if (eocd < 0) return null;
    let count = tail.readUInt16LE(eocd + 10);
    let directorySize = tail.readUInt32LE(eocd + 12);
    let directoryOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      // ZIP64: the locator sits just before the classic record.
      if (eocd < 20 || tail.readUInt32LE(eocd - 20) !== ZIP64_LOCATOR) return null;
      const record = Buffer.alloc(56);
      await file.read(record, 0, 56, Number(tail.readBigUInt64LE(eocd - 12)));
      if (record.readUInt32LE(0) !== ZIP64_EOCD) return null;
      count = Number(record.readBigUInt64LE(32));
      directorySize = Number(record.readBigUInt64LE(40));
      directoryOffset = Number(record.readBigUInt64LE(48));
    }
    if (directorySize > MAX_CENTRAL_DIRECTORY_BYTES || directoryOffset + directorySize > size) return null;
    const directory = Buffer.alloc(directorySize);
    await file.read(directory, 0, directorySize, directoryOffset);
    const entries: ZipEntry[] = [];
    let totalBytes = 0;
    let seen = 0;
    for (let at = 0; seen < count && at + 46 <= directory.length; seen++) {
      if (directory.readUInt32LE(at) !== CENTRAL_HEADER) return null;
      const nameLength = directory.readUInt16LE(at + 28);
      const extraLength = directory.readUInt16LE(at + 30);
      const commentLength = directory.readUInt16LE(at + 32);
      let entrySize = directory.readUInt32LE(at + 24);
      if (entrySize === 0xffffffff) {
        // ZIP64 extended information: the uncompressed size comes first.
        const extra = directory.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
        for (let x = 0; x + 4 <= extra.length;) {
          const id = extra.readUInt16LE(x);
          const length = extra.readUInt16LE(x + 2);
          if (id === 0x0001 && length >= 8) { entrySize = Number(extra.readBigUInt64LE(x + 4)); break; }
          x += 4 + length;
        }
      }
      const name = directory.toString("utf8", at + 46, at + 46 + nameLength);
      const isDirectory = name.endsWith("/");
      if (!isDirectory) totalBytes += entrySize;
      if (entries.length < maxEntries) entries.push({ name, size: entrySize, directory: isDirectory });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return { entries, count: seen, totalBytes };
  } catch {
    return null;
  } finally {
    await file.close().catch(() => {});
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** Archive names are untrusted: one line each, no markup. */
const clean = (name: string) =>
  [...name].map((char) => char.charCodeAt(0) < 0x20 || char === "\u007f" ? "?" : char).join("")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function formatZipListing(listing: ZipListing): string {
  const shown = listing.entries.length;
  const lines = listing.entries.map((entry) => entry.directory ? `${clean(entry.name)}` : `${clean(entry.name)} (${formatBytes(entry.size)})`);
  const more = listing.count - shown;
  return [
    `<zip-contents entries="${listing.count}" uncompressed="${formatBytes(listing.totalBytes)}"${more > 0 ? ` shown="${shown}"` : ""}>`,
    ...lines,
    ...(more > 0 ? [`… ${more} more entries not listed`] : []),
    "</zip-contents>",
  ].join("\n");
}

/** The provider text with a file list after each attached .zip tag of THIS
 * message. The stored message is unchanged; a tag that is not a readable
 * zip on this machine (a web client, a moved file) is left as it was. */
export async function withZipListings(text: string): Promise<string> {
  if (!text.includes("<attached-file") || !/\.zip"/i.test(text)) return text;
  const tags = attachmentTagCandidates(text, FILE_TAG)
    .filter((tag) => isAbsolute(tag.path) && /\.zip$/i.test(tag.path) && !tag.path.includes("\0"))
    .slice(0, ZIP_LISTING_MAX_ARCHIVES);
  const listings = await Promise.all(tags.map((tag) => readZipListing(tag.path)));
  let result = text;
  for (let index = tags.length - 1; index >= 0; index--) {
    const listing = listings[index];
    if (!listing) continue;
    const tag = tags[index]!;
    result = `${result.slice(0, tag.end)}\n${formatZipListing(listing)}${result.slice(tag.end)}`;
  }
  return result;
}
