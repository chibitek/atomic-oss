// Plain text out of a small Word, PowerPoint or Excel file (the zipped XML
// formats), so a bot can read a document from Drive or OneDrive without the
// file ever touching disk. Bounded at every step; anything unusual (zip64,
// encryption, an unknown compression method) yields null, never a throw.
import { inflateRawSync } from "node:zlib";

const MAX_ENTRIES = 2_000;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 48 * 1024 * 1024;

export type OfficeKind = "docx" | "pptx" | "xlsx";

export function officeKind(name: string, mimeType = ""): OfficeKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".docx") || mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (lower.endsWith(".pptx") || mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation") return "pptx";
  if (lower.endsWith(".xlsx") || mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  return null;
}

function readZip(buffer: Buffer): Map<string, Buffer> | null {
  const floor = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= floor; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES || offset >= buffer.length) return null;
  const files = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) return null;
    if (!name.endsWith(".xml") || size > MAX_ENTRY_BYTES) continue;
    total += size;
    if (total > MAX_TOTAL_BYTES) return null;
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) return null;
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + compressed);
    if (data.length !== compressed) return null;
    try {
      if (method === 0) files.set(name, Buffer.from(data));
      else if (method === 8) files.set(name, inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }));
    } catch {
      return null;
    }
  }
  return files;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

function paragraphs(xml: string, paragraphTag: string, textTag: string): string {
  const out: string[] = [];
  for (const paragraph of xml.split(`</${paragraphTag}>`)) {
    const pieces = [...paragraph.matchAll(new RegExp(`<${textTag}(?:\\s[^>]*)?>([^<]*)</${textTag}>|<w:tab/>`, "g"))]
      .map((match) => (match[0] === "<w:tab/>" ? "\t" : decodeEntities(match[1] ?? "")));
    const line = pieces.join("");
    if (line.trim()) out.push(line);
  }
  return out.join("\n");
}

function numbered(files: Map<string, Buffer>, pattern: RegExp): Array<[number, string]> {
  return [...files.keys()]
    .map((name) => [Number(pattern.exec(name)?.[1] ?? NaN), name] as [number, string])
    .filter(([index]) => Number.isFinite(index))
    .sort((a, b) => a[0] - b[0]);
}

function xlsxText(files: Map<string, Buffer>): string {
  const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((match) => [...match[1]!.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => decodeEntities(t[1] ?? "")).join(""));
  const sheets: string[] = [];
  for (const [index, name] of numbered(files, /^xl\/worksheets\/sheet(\d+)\.xml$/)) {
    const xml = files.get(name)!.toString("utf8");
    const rows: string[] = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cell of row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attributes = cell[1] ?? "";
        const body = cell[2] ?? "";
        const type = /\bt="([^"]+)"/.exec(attributes)?.[1];
        const value = /<v>([^<]*)<\/v>/.exec(body)?.[1];
        if (type === "s" && value !== undefined) cells.push(shared[Number(value)] ?? "");
        else if (type === "inlineStr") cells.push(decodeEntities(/<t(?:\s[^>]*)?>([^<]*)<\/t>/.exec(body)?.[1] ?? ""));
        else cells.push(value !== undefined ? decodeEntities(value) : "");
      }
      if (cells.some((cell) => cell.trim())) rows.push(cells.join("\t"));
    }
    sheets.push(`Sheet ${index}\n${rows.join("\n")}`);
  }
  return sheets.join("\n\n");
}

/** The document's text, or null when the file cannot be read this way. */
export function officeText(kind: OfficeKind, bytes: Buffer): string | null {
  const files = readZip(bytes);
  if (!files) return null;
  if (kind === "docx") {
    const document = files.get("word/document.xml");
    return document ? paragraphs(document.toString("utf8"), "w:p", "w:t") : null;
  }
  if (kind === "pptx") {
    const slides = numbered(files, /^ppt\/slides\/slide(\d+)\.xml$/)
      .map(([index, name]) => `Slide ${index}\n${paragraphs(files.get(name)!.toString("utf8"), "a:p", "a:t")}`);
    return slides.length ? slides.join("\n\n") : null;
  }
  return xlsxText(files);
}
