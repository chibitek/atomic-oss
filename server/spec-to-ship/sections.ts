// Markdown headings as sections, for the Spec to Ship validators. Headings
// inside fenced code are not headings.

export interface Section {
  level: number;
  title: string;
  /** Lowercase words only, for matching ("Tech stack!" -> "tech stack"). */
  key: string;
  /** 1-based line of the heading. */
  line: number;
  /** Everything up to the next heading of the same or a higher level,
   * subsections included. */
  body: string;
}

export const sectionKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim();

export function parseSections(markdown: string): Section[] {
  const lines = markdown.split(/\r?\n/);
  const headings: { level: number; title: string; index: number }[] = [];
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      return;
    }
    if (fence) return;
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) headings.push({ level: heading[1].length, title: heading[2].trim(), index });
  });
  return headings.map((heading, position) => {
    const next = headings.slice(position + 1).find((later) => later.level <= heading.level);
    const body = lines.slice(heading.index + 1, next ? next.index : lines.length).join("\n");
    return { level: heading.level, title: heading.title, key: sectionKey(heading.title), line: heading.index + 1, body };
  });
}

/** Template placeholders: `<fill in: ...>`, TODO and TBD. */
export const PLACEHOLDER = /<fill in[^>]*>|\bTODO\b|\bTBD\b/gi;

/** A section body with comments, placeholders and markup removed. Empty
 * when the writer has not filled it in. */
export function substance(body: string, { allowPlaceholders = false } = {}): string {
  let text = body.replace(/<!--[\s\S]*?-->/g, " ");
  if (!allowPlaceholders) text = text.replace(PLACEHOLDER, " ");
  return text
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*$/gm, " ")
    .replace(/[#>*_`|\-:[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
