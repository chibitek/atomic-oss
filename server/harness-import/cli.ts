// `pnpm import:harness <source> <dir> --out <dir> [--include-disabled]`
import { harnessAdapter, HARNESS_ADAPTERS } from "./adapters.ts";
import { convertHarness } from "./convert.ts";
import { counts } from "./report.ts";
import { writeReviewFolder } from "./output.ts";

const SOURCES = HARNESS_ADAPTERS.map((adapter) => adapter.id);

export const USAGE = `Usage: pnpm import:harness <${SOURCES.join("|")}> <dir> --out <dir> [--include-disabled]`;

export interface CliArgs {
  source: string;
  backupDir: string;
  outDir: string;
  includeDisabled: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const positional: string[] = [];
  let outDir: string | undefined;
  let includeDisabled = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out") outDir = argv[++i];
    else if (arg.startsWith("--out=")) outDir = arg.slice(6);
    else if (arg === "--include-disabled") includeDisabled = true;
    else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}\n${USAGE}`);
    else positional.push(arg);
  }
  const [source, backupDir] = positional;
  if (!source || !harnessAdapter(source)) {
    throw new Error(`Unsupported source ${JSON.stringify(source ?? "")}; available: ${SOURCES.join(", ")}.\n${USAGE}`);
  }
  if (!backupDir || !outDir || positional.length > 2) throw new Error(USAGE);
  return { source, backupDir, outDir, includeDisabled };
}

export function runImport(args: CliArgs, log: (line: string) => void = console.log): void {
  const adapter = harnessAdapter(args.source)!;
  const folder = adapter.checkFolder(args.backupDir);
  if (!folder.ok) throw new Error(folder.error);
  const rules = adapter.rules();
  const source = adapter.read(folder.root, { rules, app: false });
  const result = convertHarness(source, { rules, includeDisabled: args.includeDisabled });
  const written = writeReviewFolder(result, {
    outDir: args.outDir,
    sourceRoot: source.root,
    includeDisabled: args.includeDisabled,
  });
  const c = counts(result.report);
  log(`Wrote review folder: ${written.outDir}`);
  log(`  bots ${c.botsConverted}, routines ${c.routinesConverted} (paused), playbooks ${c.playbooksFromTriggers}, skills ${c.skillsConverted} (${c.skillsEmbeddedInTeamFile} in team.md), MCP servers ${c.mcpServers}`);
  log(`  held back ${c.heldBackItems}, dropped ${result.report.dropped.length}`);
  log("Nothing was imported. Read REPORT.md, then use Templates > Import with team.md.");
}
