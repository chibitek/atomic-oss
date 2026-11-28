// Where a Grok Bot's memory lands in Atomic. Grok kept memory/profile.md
// (always in context), a few topic files and one log per month. Atomic loads
// MEMORY.md at every session start under a small budget and reads
// memory/<topic>.md files on demand, each capped in size. So a profile that
// fits the budget becomes MEMORY.md; a longer one stays whole in a topic file
// with a pointer and its opening lines in MEMORY.md. Monthly logs become
// topic files, split into parts when a month outgrows the file cap.

/** Mirrors server/workspace.ts MEMORY_MAX_LINES / MEMORY_MAX_BYTES. */
export const MEMORY_INDEX_BUDGET = { lines: 200, bytes: 24_000 };
/** Under server/workspace.ts MEMORY_FILE_MAX_BYTES (256KB), with room for redaction to grow a line. */
export const MEMORY_PART_BYTES = 240 * 1024;

export const PROFILE_TOPIC = "memory/grokbot-profile.md";

export interface MemoryFileOut {
  /** Atomic memory path: MEMORY.md or memory/<topic>.md. */
  path: string;
  content: string;
  /** Source file relative to the Grok bot's memory/ folder. */
  from: string;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const lineCount = (text: string) => (text ? text.replace(/\n$/, "").split("\n").length : 0);
const fits = (text: string) => lineCount(text) <= MEMORY_INDEX_BUDGET.lines && bytes(text) <= MEMORY_INDEX_BUDGET.bytes;

/** Split on line boundaries into chunks of at most `max` bytes. A single
 * line longer than that is cut at a character boundary. */
export function splitByBytes(text: string, max: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of text.split(/(?<=\n)/)) {
    if (bytes(current) + bytes(line) <= max) {
      current += line;
      continue;
    }
    if (current) parts.push(current);
    current = "";
    let rest = line;
    while (bytes(rest) > max) {
      let cut = Math.min(rest.length, max);
      while (bytes(rest.slice(0, cut)) > max) cut = Math.floor(cut * 0.9);
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current || !parts.length) parts.push(current);
  return parts;
}

function topicParts(base: string, text: string, from: string): MemoryFileOut[] {
  const parts = splitByBytes(text, MEMORY_PART_BYTES);
  return parts.map((content, index) => ({
    path: `memory/${base}${index ? `-part-${index + 1}` : ""}.md`,
    content,
    from,
  }));
}

/** Opening lines of `text` that fit the MEMORY.md budget after `header`. */
function headThatFits(header: string, text: string): string {
  let head = "";
  for (const line of text.split(/(?<=\n)/)) {
    if (!fits(`${header}${head}${line}`)) break;
    head += line;
  }
  return head;
}

/** How a source names its memory: "Grok Bot" and "grokbot" by default. */
export interface MemorySourceNames {
  label: string;
  prefix: string;
}

export function memoryLayout(
  files: ReadonlyArray<{ file: string; content: string }>,
  names: MemorySourceNames = { label: "Grok Bot", prefix: "grokbot" },
): MemoryFileOut[] {
  const out: MemoryFileOut[] = [];
  const profileTopic = `memory/${names.prefix}-profile.md`;
  for (const { file, content } of files) {
    const text = content.endsWith("\n") ? content : `${content}\n`;
    if (file === "profile.md") {
      const whole = `# Memory\n\nImported from ${names.label}.\n\n${text}`;
      if (fits(whole)) {
        out.push({ path: "MEMORY.md", content: whole, from: file });
        continue;
      }
      const header = `# Memory\n\nImported from ${names.label}. This is the start of your notes; the whole of them is in ${profileTopic}. Read it when a task needs the detail.\n\n`;
      const head = headThatFits(header, text);
      out.push({ path: "MEMORY.md", content: `${header}${head}`, from: file });
      out.push(...topicParts(`${names.prefix}-profile`, text, file));
      continue;
    }
    const month = /^log\/(\d{4}-\d{2})\.md$/.exec(file);
    if (month) {
      out.push(...topicParts(`${names.prefix}-log-${month[1]}`, text, file));
      continue;
    }
    out.push(...topicParts(file.replace(/\.md$/, ""), text, file));
  }
  return out;
}
