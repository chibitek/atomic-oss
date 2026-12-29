// "Import from your other AI tools": list the MCP servers this computer's
// other agent tools already define, and add the ones the person picks.
// Nothing is read until they ask, nothing is added until they select Import,
// and imported servers start switched off like every other new server. The
// server never sends environment or header values here, only their names.
import { useState } from "react";
import { Download, Loader2, Search } from "lucide-react";

import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api } from "@/state/store";
import type { ThreatScanResult } from "../../shared/threat-scan";
import { ThreatScanVerdict, threatScanOf } from "./ThreatScanVerdict";

export type DetectedNote =
  | { code: "envFromEnvironment"; keys: string[] }
  | { code: "placeholder"; keys: string[] }
  | { code: "disabledInSource" };

export interface DetectedMcpServer {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  target: string;
  envKeys: string[];
  headerKeys: string[];
  sources: Array<{ id: string; label: string; detail?: string }>;
  alreadyAdded?: string;
  notes: DetectedNote[];
}

interface DetectedSource {
  id: string;
  label: string;
  state: "found" | "missing" | "unreadable";
  servers: number;
}

/** One badge per tool, with any per-project detail folded into its tooltip. */
export function sourceBadges(sources: DetectedMcpServer["sources"]): Array<{ id: string; label: string; details: string[] }> {
  const badges = new Map<string, { id: string; label: string; details: string[] }>();
  for (const source of sources) {
    const badge = badges.get(source.id) ?? { id: source.id, label: source.label, details: [] };
    if (source.detail) badge.details.push(source.detail);
    badges.set(source.id, badge);
  }
  return [...badges.values()];
}

export function noteText(note: DetectedNote): string {
  const key: LocaleKey = note.code === "envFromEnvironment"
    ? "mcp.detect.note.envFromEnvironment"
    : note.code === "placeholder" ? "mcp.detect.note.placeholder" : "mcp.detect.note.disabledInSource";
  return t(key, "keys" in note ? { keys: note.keys.join(", ") } : undefined);
}

export function McpImportDetected({ disabled, onImported }: {
  /** An organisation manages this computer's MCP servers. */
  disabled: boolean;
  onImported: (result: { servers?: unknown[]; added?: string[] }) => void;
}) {
  const [detected, setDetected] = useState<DetectedMcpServer[] | null>(null);
  const [sources, setSources] = useState<DetectedSource[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"scan" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<ThreatScanResult | null>(null);

  const scan = async () => {
    setBusy("scan");
    setError(null);
    try {
      const result: { servers?: DetectedMcpServer[]; sources?: DetectedSource[] } = await api("/api/mcp/detected");
      setDetected(result.servers ?? []);
      setSources(result.sources ?? []);
      setSelected(new Set());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const importSelected = async (overrideThreatScan = false) => {
    if (!selected.size) return;
    setBusy("import");
    setError(null);
    setBlocked(null);
    try {
      const result = await api("/api/mcp/detected/import", {
        method: "POST",
        body: JSON.stringify({ ids: [...selected], ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
      });
      onImported(result);
      setBusy(null);
      await scan();
    } catch (cause) {
      // Atomic's threat scan stopped the import: show why, and let the
      // person import the same selection anyway.
      setBlocked(threatScanOf(cause));
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(null);
    }
  };

  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const unreadable = sources.filter((source) => source.state === "unreadable").map((source) => source.label);
  const looked = sources.filter((source) => source.state !== "missing").map((source) => source.label);

  return (
    <div className="mt-4 rounded-2xl border border-hairline/50 bg-card px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("mcp.detect.title")}</div>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("mcp.detect.desc")}</p>
        </div>
        <button
          type="button"
          disabled={busy !== null || disabled}
          onClick={() => void scan()}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[12.5px] font-medium text-ink hover:bg-raised-hover disabled:opacity-40"
        >
          {busy === "scan" ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
          {detected === null ? t("mcp.detect.scan") : t("mcp.detect.rescan")}
        </button>
      </div>

      {error && <div role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">{error}</div>}
      {blocked && (
        <>
          <ThreatScanVerdict result={blocked} />
          <button
            type="button"
            disabled={busy !== null || disabled}
            onClick={() => void importSelected(true)}
            className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
          >
            {t("threatScan.addAnyway")}
          </button>
        </>
      )}

      {detected !== null && (
        <div className="mt-4">
          {looked.length > 0 && <p className="text-[11.5px] text-ink-secondary">{t("mcp.detect.looked", { sources: looked.join(", ") })}</p>}
          {unreadable.length > 0 && <p className="mt-1 text-[11.5px] text-danger">{t("mcp.detect.unreadable", { sources: unreadable.join(", ") })}</p>}
          {detected.length === 0 ? (
            <p role="status" className="mt-3 text-[12.5px] text-ink-secondary">{t("mcp.detect.empty")}</p>
          ) : null}
          {/* claude.ai connectors live in the Claude account, not in any
              file on this computer, so the importer can never list them */}
          {looked.some((source) => /claude/i.test(source)) && (
            <p className="mt-2 text-[12px] leading-relaxed text-ink-secondary" data-testid="mcp-detect-claude-note">{t("mcp.detect.claudeNote")}</p>
          )}
          {detected.length === 0 ? null : (
            <ul className="mt-3 divide-y divide-hairline/30 rounded-xl border border-hairline/40">
              {detected.map((server) => {
                const added = Boolean(server.alreadyAdded);
                const secretKeys = [...server.envKeys, ...server.headerKeys];
                return (
                  <li key={server.id} className={cn("flex items-start gap-3 px-3 py-3", added && "opacity-70")}>
                    <input
                      type="checkbox"
                      className="mt-1 accent-accent"
                      disabled={added || busy !== null || disabled}
                      checked={!added && selected.has(server.id)}
                      onChange={() => toggle(server.id)}
                      aria-label={t("mcp.detect.selectAria", { name: server.name })}
                    />
                    <div className="min-w-0 flex-1 wrap-anywhere">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={cn(FULL_NAME_CLASS, "basis-full text-[13px] font-medium text-ink")} data-mcp-name>{server.name}</span>
                        <span className="rounded-full bg-raised px-2 py-0.5 text-[10.5px] text-ink-secondary">
                          {t(server.transport === "stdio" ? "mcp.transport.stdio" : "mcp.transport.remote")}
                        </span>
                        {sourceBadges(server.sources).map((badge) => (
                          <span
                            key={badge.id}
                            title={badge.details.length ? badge.details.join("\n") : undefined}
                            className="rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] text-accent"
                          >
                            {badge.label}
                          </span>
                        ))}
                        {added && (
                          <span className="rounded-full bg-success/10 px-2 py-0.5 text-[10.5px] text-success">
                            {t("mcp.detect.alreadyAdded", { name: server.alreadyAdded! })}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 font-mono text-[11.5px] text-ink-secondary" title={server.target}>{server.target}</div>
                      {secretKeys.length > 0 && <div className="mt-1 text-[11px] text-ink-secondary">{t("mcp.detect.secrets", { keys: secretKeys.join(", ") })}</div>}
                      {server.notes.map((note, index) => (
                        <div key={index} className="mt-1 text-[11px] text-ink-secondary">{noteText(note)}</div>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {detected.some((server) => !server.alreadyAdded) && (
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                disabled={busy !== null || disabled || selected.size === 0}
                onClick={() => void importSelected()}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-[12.5px] font-medium text-white disabled:opacity-40"
              >
                {busy === "import" ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                {t("mcp.detect.import", { count: selected.size })}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
