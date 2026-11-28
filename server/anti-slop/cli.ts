// pnpm copy:check [--strict] [--json] [--allow-proof] [path ...]
// pnpm copy:check --mark-proof <file> [--write]
//
// Exit 0 when the copy passes, 1 on violations, 2 on a usage error.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { formatFindings, markUnsourcedClaims } from "./checker.ts";
import { runCopyGate } from "./copy-gate.ts";

const USAGE = `usage: copy:check [--strict] [--json] [--allow-proof] [path ...]
       copy:check --mark-proof <file> [--write]`;

function main(argv: string[]): number {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const paths = argv.filter((arg) => !arg.startsWith("--"));
  const known = new Set(["--strict", "--json", "--allow-proof", "--mark-proof", "--write", "--help"]);
  const unknown = [...flags].filter((flag) => !known.has(flag));
  if (flags.has("--help") || unknown.length) {
    console.error(unknown.length ? `unknown option ${unknown.join(", ")}\n${USAGE}` : USAGE);
    return unknown.length ? 2 : 0;
  }

  if (flags.has("--mark-proof")) {
    if (paths.length !== 1) {
      console.error(USAGE);
      return 2;
    }
    const file = resolve(paths[0]);
    const { text, marked } = markUnsourcedClaims(readFileSync(file, "utf8"));
    if (flags.has("--write")) {
      writeFileSync(file, text);
      console.error(`${paths[0]}: marked ${marked} claim(s) with [needs number]`);
    } else {
      process.stdout.write(text);
    }
    return 0;
  }

  let result: ReturnType<typeof runCopyGate>;
  try {
    result = runCopyGate({
      root: process.cwd(),
      paths: paths.length ? paths : undefined,
      strict: flags.has("--strict"),
      allowProof: flags.has("--allow-proof"),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (flags.has("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const file of result.files) for (const line of formatFindings(file.path, file.report)) console.log(line);
    const verdict = result.failed ? "FAIL" : "pass";
    console.log(`copy gate: ${verdict} (${result.files.length} file(s), ${result.errors} error(s), ${result.warnings} warning(s)${flags.has("--strict") ? ", strict" : ""})`);
  }
  return result.failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
