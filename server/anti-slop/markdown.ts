// Turn a Markdown (or HTML) page into the prose a reader actually reads,
// without moving anything: every hidden character becomes a space and every
// newline stays, so an offset in the masked text is the same offset in the
// file. Code, URLs, comments and tags are hidden; link text stays.

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** Fold typographic variants to the plain characters the rules match.
 * Every replacement is one UTF-16 unit for one, so offsets do not shift. */
export function normalizeTypography(text: string): string {
  return text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, "\"")
    .replace(/\u2011/g, "-")
    .replace(/\u00a0/g, " ");
}

/** Hide fenced code blocks, fences included. */
function maskFences(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      if (fence) {
        const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
        return blank(line);
      }
      const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (open) {
        fence = open[1];
        return blank(line);
      }
      return line;
    })
    .join("\n");
}

/** The prose of `text` with everything else blanked. A page can switch the
 * gate off around a quoted passage with `<!-- copy-gate: off -->` and back
 * on with `<!-- copy-gate: on -->`; the em dash rule still sees it. */
export function maskMarkup(text: string): string {
  let out = text;
  out = out.replace(/^---\n[\s\S]*?\n---(?=\n|$)/, blank);
  out = out.replace(/<!--\s*copy-gate:\s*off\s*-->[\s\S]*?(?:<!--\s*copy-gate:\s*on\s*-->|$)/gi, blank);
  out = maskFences(out);
  out = out.replace(/<!--[\s\S]*?-->/g, blank);
  out = out.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, blank);
  out = out.replace(/(`+)[^\n]*?\1/g, blank);
  out = out.replace(/\]\([^)\n]*\)/g, (link) => `]${blank(link.slice(1))}`);
  out = out.replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, blank);
  out = out.replace(/<https?:[^>\s]+>/g, blank);
  out = out.replace(/\bhttps?:\/\/[^\s)>\]]+/g, blank);
  out = out.replace(/<\/?[a-zA-Z][^>\n]*>/g, blank);
  out = out.replace(/&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, blank);
  out = out.replace(/!(?=\[)/g, " ");
  return out;
}

/** The URLs a page links to, in order. */
export function linksIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) found.add(match[1]);
  for (const match of text.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)) found.add(match[1]);
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s)>\]"'`]+/g)) found.add(match[0].replace(/[.,;:]+$/, ""));
  return [...found];
}

/** Fenced code blocks and inline code spans, exactly as written. */
export function codeIn(text: string): string[] {
  const blocks: string[] = [];
  const lines = text.split("\n");
  let fence: string | null = null;
  let current: string[] = [];
  const prose: string[] = [];
  for (const line of lines) {
    if (fence) {
      current.push(line);
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        blocks.push(current.join("\n"));
        fence = null;
        current = [];
      }
      continue;
    }
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      current = [line];
      continue;
    }
    prose.push(line);
  }
  if (fence) blocks.push(current.join("\n"));
  for (const match of prose.join("\n").matchAll(/(`+)[^\n]*?\1/g)) blocks.push(match[0]);
  return blocks;
}
