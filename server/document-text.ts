// The text of a document somebody sent, for a bot that has no file tools of
// its own: PDF, Word, PowerPoint, Excel and anything that is plain text.
// Null when there is no text to read (a scan, a picture, an archive).
import { officeKind, officeText } from "./office-text.ts";

const PDF_MAX_PAGES = 300;
const PDF_MAX_CHARS = 200_000;
const PDF_MAX_MS = 20_000;

export async function documentText(name: string, mime: string, bytes: Buffer): Promise<string | null> {
  const office = officeKind(name, mime);
  const text = office ? officeText(office, bytes)
    : bytes.subarray(0, 1024).includes("%PDF-") ? await pdfText(bytes)
      : plainText(bytes);
  return text?.trim() ? text : null;
}

function plainText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return null; }
}

async function pdfText(bytes: Buffer): Promise<string | null> {
  // Loaded on first use: most installs never read a PDF this way.
  const { getDocumentProxy } = await import("unpdf");
  const until = Date.now() + PDF_MAX_MS;
  const pdf = await getDocumentProxy(new Uint8Array(bytes)).catch(() => null);
  if (!pdf) return null;
  try {
    const pages: string[] = [];
    let size = 0;
    for (let number = 1; number <= Math.min(pdf.numPages, PDF_MAX_PAGES) && size < PDF_MAX_CHARS && Date.now() < until; number += 1) {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      const page = items.map((item) => "str" in item ? `${item.str}${item.hasEOL ? "\n" : ""}` : "").join("");
      if (page.trim()) pages.push(`Page ${number}\n${page}`);
      size += page.length;
    }
    if (pages.length && (pdf.numPages > PDF_MAX_PAGES || size >= PDF_MAX_CHARS || Date.now() >= until)) pages.push("(later pages were not read)");
    return pages.join("\n\n");
  } catch {
    return null;
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}
