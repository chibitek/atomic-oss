// The verdict of Atomic's threat scan (shared/threat-scan.ts, run by the
// GitHub threat review add-on), shown where an install is approved: the
// skill review dialog, the MCP servers tab, the Marketplace, Import from
// other tools, and Settings > Add-ons.
import { THREAT_BLOCK_CODE, type ThreatScanResult, type ThreatSeverity } from "../../shared/threat-scan";
import { t } from "@/lib/i18n";
import { ApiError } from "@/state/store";

/** The findings a refused install came back with, if that is why it was
 * refused. */
export function threatScanOf(error: unknown): ThreatScanResult | null {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") return null;
  const body = error.body as { code?: unknown; threatScan?: unknown };
  return body.code === THREAT_BLOCK_CODE && body.threatScan && typeof body.threatScan === "object" ? body.threatScan as ThreatScanResult : null;
}

const HEADING = {
  clean: () => t("threatScan.clean"),
  review: () => t("threatScan.review"),
  block: () => t("threatScan.block"),
} as const;

const SEVERITY: Record<ThreatSeverity, () => string> = {
  critical: () => t("threatScan.severity.critical"),
  high: () => t("threatScan.severity.high"),
  medium: () => t("threatScan.severity.medium"),
  low: () => t("threatScan.severity.low"),
};

const TONE = {
  clean: "bg-inset text-ink-secondary",
  review: "bg-warning/10 text-warning",
  block: "bg-danger/10 text-danger",
} as const;

export function ThreatScanVerdict({ result, limit = 5, compact = false }: { result: ThreatScanResult; limit?: number; compact?: boolean }) {
  const shown = compact ? [] : result.findings.slice(0, limit);
  const more = result.findings.length + result.omitted - shown.length;
  return (
    <div
      role={result.verdict === "block" ? "alert" : "status"}
      data-threat-verdict={result.verdict}
      className={`mt-2 rounded-lg px-3 py-2 text-[11.5px] leading-relaxed ${TONE[result.verdict]}`}
    >
      <div className="font-medium">
        {HEADING[result.verdict]()} · {t("threatScan.score", { score: result.score })}
      </div>
      {!compact && result.verdict === "block" && <div className="mt-0.5">{t("threatScan.blockNote")}</div>}
      {!compact && result.verdict === "review" && <div className="mt-0.5">{t("threatScan.reviewNote")}</div>}
      {shown.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {shown.map((finding) => (
            <li key={`${finding.rule}:${finding.file}:${finding.line}`} className="break-words">
              <span className="font-medium">{SEVERITY[finding.severity]()}</span>{" "}
              {finding.rule}{" "}
              <span className="font-mono">{finding.file}{finding.line ? `:${finding.line}` : ""}</span>
              {finding.snippet && <span className="block break-all font-mono text-[10.5px] opacity-80">{finding.snippet}</span>}
            </li>
          ))}
        </ul>
      )}
      {!compact && more > 0 && <div className="mt-0.5">{t("threatScan.more", { count: more })}</div>}
      {!compact && result.coverage.partial && <div className="mt-0.5">{t("threatScan.partial")}</div>}
    </div>
  );
}
