import { describe, expect, it } from "vitest";

import { parseBlocks, parseInline, safeHref } from "../src/markdown";

describe("inline markdown", () => {
  it("reads code, bold, italic and nesting", () => {
    expect(parseInline("run `npm test` **now** and *then* **_both_**")).toEqual([
      { type: "text", text: "run " },
      { type: "code", text: "npm test" },
      { type: "text", text: " " },
      { type: "strong", children: [{ type: "text", text: "now" }] },
      { type: "text", text: " and " },
      { type: "em", children: [{ type: "text", text: "then" }] },
      { type: "text", text: " " },
      { type: "strong", children: [{ type: "em", children: [{ type: "text", text: "both" }] }] },
    ]);
  });

  it("leaves snake_case, lone stars and unclosed markers as text", () => {
    expect(parseInline("my_var_name and 2 * 3 and **open")).toEqual([{ type: "text", text: "my_var_name and 2 * 3 and **open" }]);
  });

  it("does not parse markers inside inline code", () => {
    expect(parseInline("`**x**`")).toEqual([{ type: "code", text: "**x**" }]);
  });

  it("links only http and https", () => {
    expect(parseInline("[docs](https://example.com/a) [bad](javascript:alert(1)) [file](file:///etc/passwd)")).toEqual([
      { type: "link", href: "https://example.com/a", children: [{ type: "text", text: "docs" }] },
      { type: "text", text: " bad) file" },
    ]);
    expect(safeHref("command:workbench.action.quit")).toBeUndefined();
    expect(safeHref("http://x.test/")).toBe("http://x.test/");
  });

  it("links bare URLs without the trailing punctuation", () => {
    expect(parseInline("See https://example.com/path.")).toEqual([
      { type: "text", text: "See " },
      { type: "link", href: "https://example.com/path", children: [{ type: "text", text: "https://example.com/path" }] },
      { type: "text", text: "." },
    ]);
  });

  it("keeps HTML as text and honours escapes and line breaks", () => {
    expect(parseInline("<img src=x onerror=alert(1)>\n\\*literal\\*")).toEqual([
      { type: "text", text: "<img src=x onerror=alert(1)>" },
      { type: "br" },
      { type: "text", text: "*literal*" },
    ]);
  });
});

describe("block markdown", () => {
  it("reads headings, paragraphs, rules and fenced code", () => {
    expect(parseBlocks("# Plan\nFirst line\nsecond line\n\n---\n```ts\nconst a = 1;\n\n```\n")).toEqual([
      { type: "heading", level: 1, children: [{ type: "text", text: "Plan" }] },
      { type: "paragraph", children: [{ type: "text", text: "First line" }, { type: "br" }, { type: "text", text: "second line" }] },
      { type: "rule" },
      { type: "code", lang: "ts", text: "const a = 1;\n" },
    ]);
  });

  it("keeps an unclosed fence open to the end (a reply still streaming)", () => {
    expect(parseBlocks("```py\nprint(1)")).toEqual([{ type: "code", lang: "py", text: "print(1)" }]);
  });

  it("reads bullet and numbered lists with nesting", () => {
    const blocks = parseBlocks("Steps:\n1. Install\n2. Run `x`\n   - fast\n   - slow\n3. Done");
    expect(blocks[0]).toEqual({ type: "paragraph", children: [{ type: "text", text: "Steps:" }] });
    const list = blocks[1];
    expect(list.type).toBe("list");
    if (list.type !== "list") return;
    expect(list.ordered).toBe(true);
    expect(list.start).toBe(1);
    expect(list.items).toHaveLength(3);
    expect(list.items[1]).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "Run " }, { type: "code", text: "x" }] },
      { type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", children: [{ type: "text", text: "fast" }] }], [{ type: "paragraph", children: [{ type: "text", text: "slow" }] }]] },
    ]);
  });

  it("reads blockquotes", () => {
    expect(parseBlocks("> quoted **bit**\n> more")).toEqual([
      { type: "quote", children: [{ type: "paragraph", children: [{ type: "text", text: "quoted " }, { type: "strong", children: [{ type: "text", text: "bit" }] }, { type: "br" }, { type: "text", text: "more" }] }] },
    ]);
  });

  it("reads simple tables with alignment", () => {
    expect(parseBlocks("| Name | Count |\n| :--- | ---: |\n| a \\| b | `1` |\n| c |")).toEqual([
      {
        type: "table",
        align: ["left", "right"],
        header: [[{ type: "text", text: "Name" }], [{ type: "text", text: "Count" }]],
        rows: [
          [[{ type: "text", text: "a | b" }], [{ type: "code", text: "1" }]],
          [[{ type: "text", text: "c" }], []],
        ],
      },
    ]);
  });

  it("does not start a list from a number mid-paragraph", () => {
    expect(parseBlocks("We shipped\n2. things")).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "We shipped" }, { type: "br" }, { type: "text", text: "2. things" }] },
    ]);
  });
});
