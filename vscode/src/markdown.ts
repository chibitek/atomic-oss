// The Markdown subset bots write, parsed to a tree the webview turns into DOM
// nodes. Nothing here produces HTML, so bot text never reaches innerHTML.

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "br" };

export type Align = "left" | "center" | "right" | null;

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "quote"; children: Block[] }
  | { type: "table"; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

/** Only web links open; anything else (file:, command:, javascript:) stays text. */
export function safeHref(href: string): string | undefined {
  try {
    const url = new URL(href.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const BARE_URL = /^https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"*_]/;
const WORD = /[\p{L}\p{N}]/u;

function pushText(out: Inline[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.type === "text") last.text += text;
  else out.push({ type: "text", text });
}

/** Closing delimiter for emphasis: not preceded by whitespace, and for "_" not inside a word. */
function findClose(text: string, from: number, marker: string): number {
  for (let index = from; index < text.length; index++) {
    if (text[index] === "\\") {
      index++;
      continue;
    }
    if (text[index] === "`") {
      const run = /^`+/.exec(text.slice(index))![0];
      const close = text.indexOf(run, index + run.length);
      if (close > 0) index = close + run.length - 1;
      continue;
    }
    if (!text.startsWith(marker, index) || index === from) continue;
    if (/\s/.test(text[index - 1])) continue;
    if (marker.length === 1 && text[index + 1] === marker) {
      index++;
      continue;
    }
    if (marker[0] === "_" && WORD.test(text[index + marker.length] ?? "")) continue;
    return index;
  }
  return -1;
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const rest = text.slice(index);
    if (char === "\\" && index + 1 < text.length && /[\\`*_[\]()#>|~!-]/.test(text[index + 1])) {
      pushText(out, text[index + 1]);
      index += 2;
      continue;
    }
    if (char === "\n") {
      out.push({ type: "br" });
      index++;
      continue;
    }
    if (char === "`") {
      const run = /^`+/.exec(rest)![0];
      const close = text.indexOf(run, index + run.length);
      if (close > 0) {
        const body = text.slice(index + run.length, close);
        out.push({ type: "code", text: /^ .* $/.test(body) && body.trim() ? body.slice(1, -1) : body });
        index = close + run.length;
        continue;
      }
      pushText(out, run);
      index += run.length;
      continue;
    }
    if ((char === "*" || char === "_") && rest[1] === char && rest[2] && !/\s/.test(rest[2])) {
      const marker = char + char;
      const leftWord = char === "_" && WORD.test(text[index - 1] ?? "");
      const close = leftWord ? -1 : findClose(text, index + 2, marker);
      if (close > 0) {
        out.push({ type: "strong", children: parseInline(text.slice(index + 2, close)) });
        index = close + 2;
        continue;
      }
    } else if ((char === "*" || char === "_") && rest[1] && !/\s/.test(rest[1]) && rest[1] !== char) {
      const leftWord = char === "_" && WORD.test(text[index - 1] ?? "");
      const close = leftWord ? -1 : findClose(text, index + 1, char);
      if (close > 0) {
        out.push({ type: "em", children: parseInline(text.slice(index + 1, close)) });
        index = close + 1;
        continue;
      }
    }
    if (char === "[") {
      const link = /^\[([^\]\n]+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (link) {
        const href = safeHref(link[2]);
        const children = parseInline(link[1]);
        if (href) out.push({ type: "link", href, children });
        else {
          for (const child of children) {
            if (child.type === "text") pushText(out, child.text);
            else out.push(child);
          }
        }
        index += link[0].length;
        continue;
      }
    }
    if (char === "<") {
      const auto = /^<(https?:\/\/[^\s>]+)>/.exec(rest);
      const href = auto && safeHref(auto[1]);
      if (auto && href) {
        out.push({ type: "link", href, children: [{ type: "text", text: auto[1] }] });
        index += auto[0].length;
        continue;
      }
    }
    if (char === "h" && !WORD.test(text[index - 1] ?? "")) {
      const bare = BARE_URL.exec(rest);
      const href = bare && safeHref(bare[0]);
      if (bare && href) {
        out.push({ type: "link", href, children: [{ type: "text", text: bare[0] }] });
        index += bare[0].length;
        continue;
      }
    }
    pushText(out, char);
    index++;
  }
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?: +(.*))?$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char === "\\" && body[index + 1] === "|") {
      cell += "|";
      index++;
    } else if (char === "`") {
      inCode = !inCode;
      cell += char;
    } else if (char === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: string[], index: number): boolean {
  return lines[index].includes("|") && index + 1 < lines.length && lines[index + 1].includes("-") && TABLE_SEPARATOR.test(lines[index + 1])
    && (lines[index + 1].includes("|") || splitRow(lines[index]).length === 1);
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || isTableStart(lines, index)) return true;
  const item = ITEM.exec(line);
  return Boolean(item && item[3]?.trim() && (!/\d/.test(item[2]) || item[2].startsWith("1")));
}

const indentOf = (line: string) => /^ */.exec(line.replace(/\t/g, "    "))![0].length;
const stripIndent = (line: string, count: number) => {
  const expanded = line.replace(/\t/g, "    ");
  return expanded.slice(Math.min(count, indentOf(expanded)));
};

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const indent = indentOf(line);
      const body: string[] = [];
      index++;
      while (index < lines.length && !new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[index])) {
        body.push(stripIndent(lines[index], indent));
        index++;
      }
      index++;
      blocks.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2] ?? "") });
      index++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && lines[index].trim()) {
        const quoted = QUOTE.exec(lines[index]);
        if (!quoted && startsBlock(lines, index)) break;
        body.push(quoted ? quoted[1] : lines[index]);
        index++;
      }
      blocks.push({ type: "quote", children: parseBlocks(body.join("\n")) });
      continue;
    }
    if (isTableStart(lines, index)) {
      const header = splitRow(line);
      const align: Align[] = splitRow(lines[index + 1]).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : null);
      index += 2;
      const rows: Inline[][][] = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
        const cells = splitRow(lines[index]);
        rows.push(header.map((_, column) => parseInline(cells[column] ?? "")));
        index++;
      }
      blocks.push({ type: "table", align: header.map((_, column) => align[column] ?? null), header: header.map((cell) => parseInline(cell)), rows });
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const delimiter = first[2].slice(-1);
      const baseIndent = first[1].length;
      const items: Block[][] = [];
      let current: string[] = [];
      let contentIndent = 0;
      let blank = false;
      while (index < lines.length) {
        const raw = lines[index];
        const item = ITEM.exec(raw);
        const sameList = item && item[1].length <= baseIndent + 1 && /\d/.test(item[2]) === ordered && item[2].slice(-1) === delimiter;
        if (sameList) {
          if (current.length) items.push(parseBlocks(current.join("\n")));
          current = [item[3] ?? ""];
          contentIndent = item[1].length + item[2].length + 1;
          blank = false;
        } else if (!raw.trim()) {
          current.push("");
          blank = true;
        } else if (indentOf(raw) >= Math.min(contentIndent, baseIndent + 2)) {
          current.push(stripIndent(raw, contentIndent));
          blank = false;
        } else if (!blank && !startsBlock(lines, index)) {
          current.push(raw.trim());
        } else {
          break;
        }
        index++;
      }
      items.push(parseBlocks(current.join("\n")));
      blocks.push({ type: "list", ordered, start: ordered ? Number.parseInt(first[2], 10) : 1, items });
      continue;
    }
    const paragraph: string[] = [line.trim()];
    index++;
    while (index < lines.length && lines[index].trim() && !startsBlock(lines, index)) {
      paragraph.push(lines[index].trim());
      index++;
    }
    blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
  }
  return blocks;
}
