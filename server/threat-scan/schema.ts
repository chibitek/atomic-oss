// A stored scan result (a skill's manifest entry, a staged skill) is read
// back through this schema, so a hand-edited file cannot smuggle a verdict of
// another shape past the checks that read it.
import { z } from "zod";

import { THREAT_SEVERITIES, type ThreatScanResult } from "../../shared/threat-scan.ts";

const severity = z.enum(THREAT_SEVERITIES);

export const threatScanResultSchema: z.ZodType<ThreatScanResult> = z.object({
  target: z.string(),
  verdict: z.enum(["clean", "review", "block"]),
  score: z.number(),
  counts: z.object({ critical: z.number(), high: z.number(), medium: z.number(), low: z.number() }),
  findings: z.array(z.object({
    rule: z.string(),
    severity,
    confidence: z.enum(["confirmed", "suspected", "anomalous"]),
    file: z.string(),
    line: z.number(),
    snippet: z.string(),
  })),
  omitted: z.number(),
  coverage: z.object({ files: z.number(), bytes: z.number(), skipped: z.number(), partial: z.boolean() }),
});

/** One line for a warnings list: verdict and the most severe finding. */
export function threatWarning(result: ThreatScanResult): string | null {
  if (result.verdict === "clean") return null;
  const top = result.findings[0];
  const total = result.findings.length + result.omitted;
  const where = top ? `: ${top.severity} ${top.rule} at ${top.file}${top.line ? `:${top.line}` : ""}` : "";
  return `threat scan: ${result.verdict} (${total} finding${total === 1 ? "" : "s"}${where})`;
}
