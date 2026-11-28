// REPORT.md and manifest.json for a harness import review folder. Both are
// built only from the conversion report, which holds finding TYPES, never
// matched values.
import type { ConversionReport } from "./convert.ts";

export const MANIFEST_FORMAT = "atomic.harness-import" as const;

export interface ImportManifest {
  format: typeof MANIFEST_FORMAT;
  version: 1;
  generatedAt: string;
  source: ConversionReport["source"];
  options: { includeDisabled: boolean };
  outputs: { team: string; report: string; skills: string[] };
  counts: ReturnType<typeof counts>;
  bots: ConversionReport["bots"];
  routines: ConversionReport["routines"];
  skills: ConversionReport["skills"];
  dropped: ConversionReport["dropped"];
  heldBack: ConversionReport["heldBack"];
  mergedSkills: ConversionReport["mergedSkills"];
  nearDuplicateSkills: ConversionReport["nearDuplicateSkills"];
  apps: ConversionReport["apps"];
  limits: string[];
  mcpServers: Array<Omit<ConversionReport["mcpServers"][number], "spec"> & { transport: string; envVars: string[] }>;
  notes: string[];
}

function tally<T>(items: T[], keyOf: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[keyOf(item)] = (out[keyOf(item)] ?? 0) + 1;
  return out;
}

export function counts(report: ConversionReport) {
  const heldItems = new Map<string, ConversionReport["heldBack"][number]>();
  for (const item of report.heldBack) heldItems.set(`${item.kind}\0${item.path}`, item);
  return {
    botsConverted: report.bots.length,
    routinesConverted: report.routines.filter((r) => r.convertedAs === "routine").length,
    playbooksFromTriggers: report.routines.filter((r) => r.convertedAs === "playbook").length,
    skillsConverted: report.skills.length,
    skillsEmbeddedInTeamFile: report.skills.filter((s) => s.embedded).length,
    droppedByKind: tally(report.dropped, (item) => item.kind),
    droppedByReason: tally(report.dropped, (item) => `${item.kind}: ${item.reason.replace(/:.*$/, "")}`),
    heldBackItems: heldItems.size,
    heldBackByKind: tally([...heldItems.values()], (item) => item.kind),
    heldBackByFinding: tally(report.heldBack.flatMap((item) => item.findings), (finding) => finding),
    mcpServers: report.mcpServers.length,
  };
}

export function buildManifest(
  report: ConversionReport,
  options: { includeDisabled: boolean; skills: string[]; generatedAt?: string },
): ImportManifest {
  return {
    format: MANIFEST_FORMAT,
    version: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    source: report.source,
    options: { includeDisabled: options.includeDisabled },
    outputs: { team: "team.md", report: "REPORT.md", skills: options.skills.map((slug) => `skills/${slug}/SKILL.md`) },
    counts: counts(report),
    bots: report.bots,
    routines: report.routines,
    skills: report.skills,
    dropped: report.dropped,
    heldBack: report.heldBack,
    mergedSkills: report.mergedSkills,
    nearDuplicateSkills: report.nearDuplicateSkills,
    apps: report.apps,
    limits: report.limits,
    mcpServers: report.mcpServers.map(({ spec, ...server }) => ({
      ...server,
      transport: "url" in spec ? spec.type : "stdio",
      envVars: report.secretRefs.filter((ref) => ref.kind === "mcp-server" && ref.name === server.name).map((ref) => ref.envVar),
    })),
    notes: report.notes,
  };
}

const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\n/g, " ") || "-";
const flags = (values: string[]) => (values.length ? values.map((v) => `\`${v}\``).join(", ") : "-");

function table(headers: string[], rows: string[][]): string {
  if (!rows.length) return "_None._";
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

export function renderReport(manifest: ImportManifest): string {
  const c = manifest.counts;
  const lines: string[] = [];
  lines.push(
    "# Harness import review",
    "",
    `Source: ${manifest.source.kind} backup at \`${manifest.source.root}\`  `,
    `Generated: ${manifest.generatedAt}  `,
    `Disabled source automations converted: ${manifest.options.includeDisabled ? "yes" : "no"}`,
    "",
    "Nothing has been imported. This folder is for review. Every routine in team.md is paused.",
    "",
    "## Counts",
    "",
    table(["Item", "Count"], [
      ["Bots converted", String(c.botsConverted)],
      ["Scheduled routines converted (paused)", String(c.routinesConverted)],
      ["Event-triggered automations converted to playbooks", String(c.playbooksFromTriggers)],
      ["Custom skills converted (skills/)", String(c.skillsConverted)],
      ["Skills embedded in team.md", String(c.skillsEmbeddedInTeamFile)],
      ["MCP servers (mcp-servers.json)", String(c.mcpServers)],
      ["Items held back for review", String(c.heldBackItems)],
      ...Object.entries(c.droppedByKind).map(([kind, n]) => [`Dropped: ${kind}`, String(n)]),
    ]),
    "",
    "## Bots",
    "",
    table(
      ["Bot", "Title", "Source name", "Recommended engine", "Routines", "Playbooks", "Skills", "Flags"],
      manifest.bots.map((bot) => [
        `${bot.name}${bot.chiefOfStaff ? " (Chief of Staff)" : ""}`,
        bot.title,
        bot.sourceName,
        bot.engine,
        String(bot.routines.length),
        bot.playbooks.join(", "),
        bot.skills.length ? bot.skills.join(", ") : "-",
        flags(bot.flags),
      ]),
    ),
    "",
    "The engine is a recommendation: team files cannot carry a model or engine, so every imported bot starts on Atomic's default selection.",
    "",
    "## Routines",
    "",
    table(
      ["Routine", "Bot", "Converted as", "Schedule", "Timezone", "Destination", "Enabled in source", "Flags"],
      manifest.routines.map((r) => [
        r.name, r.bot, r.convertedAs, r.schedule, r.timeZone, r.destination, r.enabledInSource ? "yes" : "no", flags(r.flags),
      ]),
    ),
    "",
    "## Converted skills",
    "",
    table(
      ["Skill", "Files", "In team.md", "Installed on", "Referenced by", "Flags"],
      manifest.skills.map((s) => [
        s.slug, s.files.join(", "), s.embedded ? "yes" : "no", s.owners.join(", "), s.referencedBy.join(", "), flags(s.flags),
      ]),
    ),
    "",
  );
  if (manifest.mergedSkills.length || manifest.nearDuplicateSkills.length) {
    lines.push(
      "### Duplicates",
      "",
      ...manifest.mergedSkills.map((m) => `- Merged exact duplicate \`${m.slug}\` into \`${m.mergedInto}\`.`),
      ...manifest.nearDuplicateSkills.map((n) =>
        `- Near-duplicate, not merged: \`${n.a}\` and \`${n.b}\` (${n.reason}, word overlap ${n.similarity}). Keep one.`,
      ),
      "",
    );
  }
  lines.push(
    "## Dropped (not converted)",
    "",
    table(["Kind", "Name", "Path", "Reason"], manifest.dropped.map((d) => [d.kind, d.name, d.path ? `\`${d.path}\`` : "-", d.reason])),
    "",
    "## Held back for review",
    "",
    "These items matched a secret or personal-data pattern. They were not written anywhere in this folder. Only the finding type is listed, never the value.",
    "",
    table(
      ["Kind", "Name", "Path", "Field", "Finding types"],
      manifest.heldBack.map((h) => [h.kind, h.name ?? "(name withheld)", `\`${h.path}\``, h.field, h.findings.join(", ")]),
    ),
    "",
    "## MCP servers",
    "",
    "Listed in `mcp-servers.json`. Credentials are `${ENV}` references; add each server in Plugins and fill them in there. Every one starts switched off.",
    "",
    table(
      ["Server", "Transport", "Used by", "Enabled in source", "Env references"],
      manifest.mcpServers.map((server) => [
        server.name,
        server.transport,
        server.botKeys.map((key) => manifest.bots.find((bot) => bot.key === key)?.name ?? key).join(", "),
        server.enabledInSource ? "yes" : "no",
        server.envVars.join(", "),
      ]),
    ),
    "",
    "## Not carried over",
    "",
    "Channels, approval settings and memory kept outside these files. Reconnect or set them in Atomic.",
    "",
    table(
      ["Bot", "Note"],
      [
        ...manifest.bots.flatMap((bot) => (bot.notes ?? []).map((note) => [bot.name, note])),
        ...manifest.notes.map((note) => ["(all)", note]),
      ],
    ),
    "",
    "## Connector checklist",
    "",
    table(["App", "Mentioned by"], manifest.apps.map((a) => [a.label, a.usedBy.join(", ")])),
    "",
  );
  if (manifest.limits.length) lines.push("## Format limits hit", "", ...manifest.limits.map((l) => `- ${l}`), "");
  lines.push(
    "## Next steps",
    "",
    "1. Read this report, then open `team.md` and review each bot body and its standing instructions.",
    "2. Resolve every held-back item in the source backup (remove the secret or personal data), then run the importer again.",
    "3. Pick one skill from each near-duplicate pair.",
    "4. In Atomic, open Templates, choose Import, and select `team.md`. Atomic shows a preview; confirm to create the bots in their own section.",
    "5. For each bot, set the recommended engine in its settings.",
    "6. Install any skill listed as not in team.md from `skills/<slug>/SKILL.md` on the bot that needs it (Skills, Import). Atomic installs SKILL.md only; reference files are not installed.",
    "7. Wire Slack-triggered playbooks by hand (a Slack connection or a webhook trigger in Automations).",
    "8. Review each routine, especially those flagged `untrusted-provenance`, before enabling it in Automations.",
    "",
  );
  return lines.join("\n");
}
