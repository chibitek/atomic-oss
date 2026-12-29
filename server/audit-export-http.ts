// The audit trail's read routes, admin scope (none is in CLIENT_ALLOW;
// request-auth.ts): GET /api/decisions (newest rows, JSON),
// /api/decisions.csv (a date range), and Settings → Activity's
// /api/admin-activity (JSON) and /api/admin-activity.csv — admin actions
// and answered cards together, filtered by who, what and when.
//
// Every export writes one `audit.exported` admin-activity row (who, which
// log and format, range, filters, rows sent, truncated or not), which the
// SIEM stream carries too when one is on (audit-stream.ts). Settings →
// Activity's own list marks its reads with `x-atomic-activity-view: 1`, so
// browsing the screen is not an export; a script's read, or the screen's
// Export JSON link (`download=1`), is.
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  activityCsv,
  activityEntries,
  appendAdminAction,
  auditExportRow,
  parseActivityWhat,
  readAdminActivityRange,
  flushAdminActivity,
  type AdminActor,
  type AuditExport,
} from "./admin-activity.ts";
import { boundRetentionDays, decisionsCsv, readSettledDecisionRange, readSettledDecisions, type DecisionRow } from "./decision-log.ts";
import { json } from "./harness/http.ts";
import { parseUsageRange } from "./usage-ledger.ts";

/** The most rows one JSON read of the Activity list returns. */
export const AUDIT_JSON_EXPORT_MAX = 5_000;
const DAY_MS = 24 * 60 * 60_000;

export interface AuditExportRequest {
  dataDir: string;
  /** The decision rows this caller may see (the Private Bot's are the owner's). */
  visible: (rows: DecisionRow[]) => DecisionRow[];
  /** Who is asking, for the audit.exported row. */
  actor: () => AdminActor;
  /** Whether admin changes are being recorded here (shown on the Activity list). */
  recording: () => boolean;
}

const stamp = (date: Date) => date.toISOString().slice(0, 10);

function csv(res: ServerResponse, name: string, body: string): void {
  res.writeHead(200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${name}"`,
    "cache-control": "no-store",
  });
  res.end(body);
}

/** Write the export's row. Never throws: the export has already gone out. */
function record(ctx: AuditExportRequest, entry: AuditExport): void {
  try {
    appendAdminAction(ctx.dataDir, { ...auditExportRow(entry), actor: ctx.actor() });
  } catch (error) {
    console.warn(`admin activity: could not record an audit export: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Answer one of the four routes; false when the request is not one. */
export async function handleAuditExport(method: string, path: string, url: URL, req: IncomingMessage, res: ServerResponse, ctx: AuditExportRequest): Promise<boolean> {
  if (method !== "GET") return false;
  if (path === "/api/decisions") {
    const rawLimit = url.searchParams.get("limit");
    const parsedLimit = rawLimit === null ? undefined : Number(rawLimit);
    if (parsedLimit !== undefined && (!Number.isInteger(parsedLimit) || parsedLimit <= 0)) {
      json(res, 400, { error: "limit must be a positive whole number" });
      return true;
    }
    const limit = parsedLimit ?? 200;
    // One row past the limit says whether older ones were left out.
    const newest = await readSettledDecisions(ctx.dataDir, limit + 1);
    const decisions = ctx.visible(newest.slice(-limit));
    record(ctx, { log: "decisions", format: "json", filters: { limit }, rows: decisions.length, truncated: newest.length > limit });
    json(res, 200, { decisions });
    return true;
  }
  if (path === "/api/decisions.csv") {
    const range = parseUsageRange(url.searchParams.get("from"), url.searchParams.get("to"));
    if (!range) {
      json(res, 400, { error: "from and to must be YYYY-MM-DD, from no later than to, at most a year apart" });
      return true;
    }
    const rows = ctx.visible(await readSettledDecisionRange(ctx.dataDir, range));
    csv(res, `decisions-${stamp(range.from)}-${stamp(range.to)}.csv`, decisionsCsv(rows));
    record(ctx, { log: "decisions", format: "csv", from: range.from.toISOString(), to: range.to.toISOString(), rows: rows.length, truncated: false });
    return true;
  }
  if (path !== "/api/admin-activity" && path !== "/api/admin-activity.csv") return false;
  const fromParam = url.searchParams.get("from") || new Date(Date.now() - 29 * DAY_MS).toISOString().slice(0, 10);
  const range = parseUsageRange(fromParam, url.searchParams.get("to"));
  if (!range) {
    json(res, 400, { error: "from and to must be dates (YYYY-MM-DD), from no later than to, at most a year apart" });
    return true;
  }
  const what = parseActivityWhat(url.searchParams.get("what"));
  if (!what) {
    json(res, 400, { error: "what must be all, approvals, decisions, config, people, session, webhook, mcp, engine, bot, budget, visibility or audit" });
    return true;
  }
  const who = (url.searchParams.get("who") ?? "").slice(0, 200);
  await flushAdminActivity(ctx.dataDir);
  const entries = activityEntries(ctx.visible(await readSettledDecisionRange(ctx.dataDir, range)), readAdminActivityRange(ctx.dataDir, range), { what, who });
  const filters = { what, ...(who.trim() ? { who: who.trim() } : {}) };
  const exported = { log: "activity" as const, from: range.from.toISOString(), to: range.to.toISOString() };
  const name = `activity-${stamp(range.from)}-${stamp(range.to)}`;
  if (path.endsWith(".csv")) {
    csv(res, `${name}.csv`, activityCsv(entries));
    // The CSV carries every matching row: never truncated.
    record(ctx, { ...exported, format: "csv", filters, rows: entries.length, truncated: false });
    return true;
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? 500);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, AUDIT_JSON_EXPORT_MAX) : 500;
  const download = url.searchParams.get("download") === "1";
  if (download || req.headers["x-atomic-activity-view"] !== "1") {
    record(ctx, { ...exported, format: "json", filters: { ...filters, limit }, rows: Math.min(entries.length, limit), truncated: entries.length > limit });
  }
  res.setHeader("cache-control", "no-store");
  if (download) res.setHeader("content-disposition", `attachment; filename="${name}.json"`);
  json(res, 200, {
    entries: entries.slice(0, limit),
    total: entries.length,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    retentionDays: boundRetentionDays(),
    recording: ctx.recording(),
  });
  return true;
}
