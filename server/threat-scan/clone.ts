// Which folders a shell command cloned, so the scan can run on them right
// after (server/index.ts, the PostToolUse hook). Only `git clone` and
// `gh repo clone` count; a command this cannot read is simply not scanned.
import { resolve } from "node:path";

/** git clone options that take a value in the next word. */
const VALUE_OPTIONS = new Set([
  "-b", "--branch", "-o", "--origin", "-c", "--config", "--depth", "--reference", "--reference-if-able", "--separate-git-dir",
  "-u", "--upload-pack", "--template", "--filter", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "--bundle-uri", "--server-option",
]);

/** Words of one simple command, quotes removed. Anything fancier than
 * quoting (substitution, globbing) is left as written. */
function words(segment: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  let has = false;
  for (const char of segment) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      has = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (has || current) out.push(current);
      current = "";
      has = false;
      continue;
    }
    current += char;
  }
  if (has || current) out.push(current);
  return out;
}

function repoFolder(repo: string): string {
  const trimmed = repo.replace(/[/\\]+$/, "").replace(/\.git$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":")) + 1);
}

/** Absolute folders `command`, run in `cwd`, clones into. */
export function clonedDirectories(command: string, cwd: string): string[] {
  const found: string[] = [];
  let here = cwd;
  for (const segment of command.split(/&&|\|\||;|\n|\|/)) {
    const argv = words(segment.trim());
    if (!argv.length) continue;
    if (argv[0] === "cd" && argv[1] && !argv[1].startsWith("-")) {
      here = resolve(here, argv[1]);
      continue;
    }
    if (argv[0] === "git") {
      let index = 1;
      let base = here;
      while (index < argv.length && argv[index]!.startsWith("-")) {
        if (argv[index] === "-C" && argv[index + 1]) {
          base = resolve(base, argv[index + 1]!);
          index += 2;
        } else if (argv[index] === "-c") index += 2;
        else index += 1;
      }
      if (argv[index] !== "clone") continue;
      const positional: string[] = [];
      for (let at = index + 1; at < argv.length; at++) {
        const word = argv[at]!;
        if (word === "--") {
          positional.push(...argv.slice(at + 1));
          break;
        }
        if (VALUE_OPTIONS.has(word)) {
          at++;
          continue;
        }
        if (word.startsWith("-")) continue;
        positional.push(word);
      }
      const [repo, dir] = positional;
      if (repo) found.push(resolve(base, dir ?? repoFolder(repo)));
      continue;
    }
    if (argv[0] === "gh" && argv[1] === "repo" && argv[2] === "clone" && argv[3]) {
      const dir = argv[4] && argv[4] !== "--" ? argv[4] : repoFolder(argv[3]);
      found.push(resolve(here, dir));
    }
  }
  return [...new Set(found)];
}
