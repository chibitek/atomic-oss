/** The result shape of Atomic's threat scan engine (server/threat-scan), the
 * deterministic, offline check the GitHub threat review add-on runs before
 * an install and behind the threat_scan tool. Pure data: the server, the
 * agents proxy and the desktop client all read it. */

export const THREAT_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type ThreatSeverity = (typeof THREAT_SEVERITIES)[number];

/** confirmed: the mechanism is visible and unambiguous. suspected: it
 * matches a known technique but a legitimate reading exists. anomalous: out
 * of place, no demonstrated harm. */
export type ThreatConfidence = "confirmed" | "suspected" | "anomalous";

/** clean: nothing, or only low findings. review: worth a closer look (the
 * full review skill is loaded for a bot only then). block: install stops
 * unless the person overrides. */
export type ThreatVerdict = "clean" | "review" | "block";

export interface ThreatFinding {
  /** Stable rule id, for example `curl-pipe-shell`. */
  rule: string;
  severity: ThreatSeverity;
  confidence: ThreatConfidence;
  /** Path inside the target, or a label such as `mcp:notes/command`. */
  file: string;
  /** 1-based; 0 when the finding is about the whole file. */
  line: number;
  /** The matched text, capped, secrets masked, hidden characters shown. */
  snippet: string;
}

export interface ThreatScanCoverage {
  files: number;
  bytes: number;
  /** Files seen but not read (caps, deadline, unreadable). */
  skipped: number;
  /** Something in the target was not read, so clean is not a clean bill. */
  partial: boolean;
}

export interface ThreatScanResult {
  target: string;
  verdict: ThreatVerdict;
  /** 0-100, from every finding, not only the ones listed. */
  score: number;
  counts: Record<ThreatSeverity, number>;
  /** Most severe first, capped; `omitted` says how many more there were. */
  findings: ThreatFinding[];
  omitted: number;
  coverage: ThreatScanCoverage;
}

/** Error code a route answers with when a scan stops an install. */
export const THREAT_BLOCK_CODE = "threat_block";

const WEIGHT: Record<ThreatSeverity, number> = { critical: 40, high: 15, medium: 5, low: 1 };

/** The verdict, mechanically, after the review skill's own table: any
 * confirmed critical or high, or suspected criticals from two different
 * rules (one pattern repeated is one piece of evidence), blocks; anything
 * medium or above asks for a review; low alone is clean. */
export function threatVerdict(findings: readonly Pick<ThreatFinding, "rule" | "severity" | "confidence">[]): ThreatVerdict {
  const critical = findings.filter((finding) => finding.severity === "critical");
  if (critical.some((finding) => finding.confidence === "confirmed") || new Set(critical.map((finding) => finding.rule)).size >= 2) return "block";
  if (findings.some((finding) => finding.severity === "high" && finding.confidence === "confirmed")) return "block";
  if (findings.some((finding) => finding.severity !== "low")) return "review";
  return "clean";
}

export function threatScore(findings: readonly Pick<ThreatFinding, "severity">[]): number {
  return Math.min(100, findings.reduce((sum, finding) => sum + WEIGHT[finding.severity], 0));
}
