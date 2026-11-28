// A small, tolerant TOML reader for the parts of agent config files Atomic
// reads (Codex's ~/.codex/config.toml [mcp_servers.*] tables). It handles
// tables, dotted and quoted keys, strings (basic, literal, multi-line),
// numbers, booleans, arrays (multi-line, nested) and inline tables. Anything
// it cannot read is skipped to the end of that line rather than failing the
// file: a person's config must never break the app, and nothing here is ever
// written back.

type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };
type TomlTable = { [key: string]: TomlValue };

class TomlError extends Error {}

export function parseTomlLite(text: string): TomlTable {
  const root: TomlTable = {};
  let current: TomlTable = root;
  let pos = 0;

  const peek = () => text[pos];
  const skipSpaces = () => {
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  };
  const skipComment = () => {
    if (text[pos] === "#") while (pos < text.length && text[pos] !== "\n") pos += 1;
  };
  const skipBlank = () => {
    for (;;) {
      const before = pos;
      while (pos < text.length && /[ \t\r\n]/.test(text[pos]!)) pos += 1;
      skipComment();
      if (pos === before) return;
    }
  };
  const skipLine = () => {
    while (pos < text.length && text[pos] !== "\n") pos += 1;
  };

  const basicString = (): string => {
    const multi = text.startsWith('"""', pos);
    pos += multi ? 3 : 1;
    if (multi && text[pos] === "\n") pos += 1;
    let out = "";
    while (pos < text.length) {
      if (multi ? text.startsWith('"""', pos) : text[pos] === '"') {
        pos += multi ? 3 : 1;
        return out;
      }
      const ch = text[pos]!;
      if (!multi && ch === "\n") throw new TomlError("unterminated string");
      if (ch === "\\") {
        const next = text[pos + 1];
        pos += 2;
        if (next === "n") out += "\n";
        else if (next === "t") out += "\t";
        else if (next === "r") out += "\r";
        else if (next === '"' || next === "\\") out += next;
        else if (next === "u" || next === "U") {
          const length = next === "u" ? 4 : 8;
          out += String.fromCodePoint(parseInt(text.slice(pos, pos + length), 16));
          pos += length;
        } else if (multi && next === "\n") {
          while (pos < text.length && /[ \t\r\n]/.test(text[pos]!)) pos += 1;
        } else out += next ?? "";
        continue;
      }
      out += ch;
      pos += 1;
    }
    throw new TomlError("unterminated string");
  };

  const literalString = (): string => {
    const multi = text.startsWith("'''", pos);
    pos += multi ? 3 : 1;
    if (multi && text[pos] === "\n") pos += 1;
    const end = text.indexOf(multi ? "'''" : "'", pos);
    if (end < 0) throw new TomlError("unterminated string");
    const value = text.slice(pos, end);
    if (!multi && value.includes("\n")) throw new TomlError("unterminated string");
    pos = end + (multi ? 3 : 1);
    return value;
  };

  const key = (): string => {
    skipSpaces();
    if (peek() === '"') return basicString();
    if (peek() === "'") return literalString();
    const start = pos;
    while (pos < text.length && /[A-Za-z0-9_-]/.test(text[pos]!)) pos += 1;
    if (pos === start) throw new TomlError("expected a key");
    return text.slice(start, pos);
  };

  const keyPath = (): string[] => {
    const parts = [key()];
    skipSpaces();
    while (peek() === ".") {
      pos += 1;
      parts.push(key());
      skipSpaces();
    }
    return parts;
  };

  const value = (): TomlValue => {
    skipSpaces();
    const ch = peek();
    if (ch === '"') return basicString();
    if (ch === "'") return literalString();
    if (ch === "[") {
      pos += 1;
      const items: TomlValue[] = [];
      for (;;) {
        skipBlank();
        if (peek() === "]") {
          pos += 1;
          return items;
        }
        items.push(value());
        skipBlank();
        if (peek() === ",") pos += 1;
        else if (peek() !== "]") throw new TomlError("expected , or ]");
      }
    }
    if (ch === "{") {
      pos += 1;
      const table: TomlTable = {};
      for (;;) {
        skipSpaces();
        if (peek() === "}") {
          pos += 1;
          return table;
        }
        const path = keyPath();
        skipSpaces();
        if (peek() !== "=") throw new TomlError("expected =");
        pos += 1;
        assign(table, path, value());
        skipSpaces();
        if (peek() === ",") pos += 1;
        else if (peek() !== "}") throw new TomlError("expected , or }");
      }
    }
    const start = pos;
    while (pos < text.length && !/[,\]}\r\n#]/.test(text[pos]!)) pos += 1;
    const raw = text.slice(start, pos).trim();
    if (raw === "true") return true;
    if (raw === "false") return false;
    const number = Number(raw.replace(/_/g, ""));
    if (raw && Number.isFinite(number)) return number;
    // dates and anything else this reader has no use for stay as text
    if (raw) return raw;
    throw new TomlError("expected a value");
  };

  const tableAt = (base: TomlTable, path: string[]): TomlTable => {
    let table = base;
    for (const part of path) {
      const next = table[part];
      if (next && typeof next === "object" && !Array.isArray(next)) table = next;
      else {
        const created: TomlTable = {};
        table[part] = created;
        table = created;
      }
    }
    return table;
  };

  function assign(base: TomlTable, path: string[], item: TomlValue): void {
    const parent = tableAt(base, path.slice(0, -1));
    parent[path[path.length - 1]!] = item;
  }

  while (pos < text.length) {
    skipBlank();
    if (pos >= text.length) break;
    const lineStart = pos;
    try {
      if (text.startsWith("[[", pos)) {
        // arrays of tables: not used by the tables this reader serves
        pos += 2;
        keyPath();
        current = {};
        skipLine();
        continue;
      }
      if (peek() === "[") {
        pos += 1;
        const path = keyPath();
        skipSpaces();
        if (peek() !== "]") throw new TomlError("expected ]");
        pos += 1;
        current = tableAt(root, path);
        skipSpaces();
        skipComment();
        continue;
      }
      const path = keyPath();
      skipSpaces();
      if (peek() !== "=") throw new TomlError("expected =");
      pos += 1;
      assign(current, path, value());
      skipSpaces();
      skipComment();
    } catch {
      pos = lineStart;
      skipLine();
    }
  }
  return root;
}
