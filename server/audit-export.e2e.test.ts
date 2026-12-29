// Audit exports through the real server. Every export of the audit trail —
// the Activity list as CSV or JSON, the decision log as CSV or JSON — writes
// one audit.exported admin-activity row naming who took it, which log, the
// range and filters, how many rows went out, and whether some were cut off;
// browsing Settings → Activity (which marks its reads) does not. Members are
// refused and leave no row. With OMB_AUDIT_OTLP_URL set, the rows (decisions
// and admin activity, the export rows too) also reach an OTLP collector.
// The desktop app (OMB_DESKTOP_PARENT=1) keeps the same log for its owner,
// so its Settings → Activity tab works there, and a paired chat-only device
// is still refused.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verificationServerEnvironment } from "../scripts/control-omb.ts";
import { SessionRegistry } from "./sessions.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const posixOnly = describe.skipIf(process.platform === "win32");
const BOSS = "boss@example.test";
const ADA = "ada@example.test";
const COLLECTOR_KEY = "fixture-collector-key-not-real";
const VIEW = { "x-atomic-activity-view": "1" };
const month = () => new Date().toISOString().slice(0, 7);
const today = () => new Date().toISOString().slice(0, 10);

interface Booted { child: ChildProcess; base: string; home: string; log: () => string }
interface Entry {
  type: string; at: string; who: string; what: string; action?: string;
  target?: { kind: string; id?: string; name?: string }; changed?: string[];
  after?: { from?: string; to?: string; [field: string]: unknown };
}
interface Body { entries: Entry[]; total: number; decisions: unknown[]; recording: boolean; error?: string }
interface LogRecord { body: { stringValue: string } }
interface StreamedRow { action?: string; after: { log: string; format: string; truncated: boolean }; actor: unknown }

async function boot(home: string, env: NodeJS.ProcessEnv, prelude?: string): Promise<Booted> {
  const port = await freePortBlock([0, 1]);
  let log = "";
  const child = spawn(process.execPath, [...(prelude ? ["--import", prelude] : []), resolve("server/index.ts")], {
    env: { ...verificationServerEnvironment({}, home, port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (chunk) => (log += chunk));
  child.stderr!.on("data", (chunk) => (log += chunk));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`server never came up:\n${log}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  return { child, base, home, log: () => log };
}

async function call(base: string, method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = {} as Body;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* CSV */
  }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

/** The audit.exported rows, newest first, read the way the Activity screen reads. */
async function exportRows(base: string, headers: Record<string, string>): Promise<Entry[]> {
  await new Promise((r) => setTimeout(r, 150));
  const res = await call(base, "GET", "/api/admin-activity?what=audit", { ...headers, ...VIEW });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.entries;
}

posixOnly("audit exports on a shared server, streamed to an OTLP collector", () => {
  let server: Booted;
  let collector: Server;
  const received: Array<{ headers: Record<string, unknown>; records: LogRecord[] }> = [];
  const tokens: Record<string, string> = {};
  const as = (email: string) => ({ authorization: `Bearer ${tokens[email]}` });

  beforeAll(async () => {
    collector = createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        received.push({ headers: req.headers, records: JSON.parse(text).resourceLogs[0].scopeLogs[0].logRecords });
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((done) => collector.listen(0, "127.0.0.1", done));
    const home = mkdtempSync(join(tmpdir(), "omb-audit-export-"));
    mkdirSync(join(home, "tmp"));
    mkdirSync(join(home, "decisions"), { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ signIn: { admins: [BOSS], members: [ADA] } }));
    writeFileSync(join(home, "decisions", `${month()}.ndjson`), [
      { at: new Date(Date.now() - 90_000).toISOString(), threadId: "t1", requestId: "r1", botName: "Ops", tool: "Bash", summary: "echo dummy-one",
        decision: "user-approved", source: "user", actor: { kind: "session", sessionId: "s-ada", label: "ada's laptop", email: ADA } },
      { at: new Date(Date.now() - 80_000).toISOString(), threadId: "t1", requestId: "r2", botName: "Ops", tool: "Bash", summary: "echo dummy-two",
        decision: "user-denied", source: "user", actor: { kind: "session", sessionId: "s-ada", label: "ada's laptop", email: ADA } },
      { at: new Date(Date.now() - 70_000).toISOString(), threadId: "t1", requestId: "r3", tool: "Read", decision: "auto-approved", source: "full-access" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");
    const role = (email: string) => (email === BOSS ? ["admin", "client"] as const : ["client"] as const);
    const registry = new SessionRegistry({ file: join(home, "sessions.json"), emailScopes: (email) => [...role(email)] });
    for (const email of [BOSS, ADA]) tokens[email] = registry.issue({ label: `${email.split("@")[0]}'s laptop`, email, scopes: [...role(email)] }).token;
    registry.close();
    server = await boot(home, {
      OMB_AUDIT_OTLP_URL: `http://127.0.0.1:${(collector.address() as { port: number }).port}`,
      OMB_AUDIT_OTLP_HEADERS: `x-api-key=${COLLECTOR_KEY}`,
    });
  }, 60_000);

  afterAll(async () => {
    if (server) {
      await waitForExit(server.child, { signal: "SIGTERM" });
      await removeTempDir(server.home);
    }
    collector?.close();
  });

  it("says where it streams without printing the collector's key", () => {
    expect(server.log()).toMatch(/audit stream: sending decision and admin activity rows to OTLP http:\/\/127\.0\.0\.1:\d+\/v1\/logs/);
    expect(server.log()).not.toContain(COLLECTOR_KEY);
  });

  it("refuses a member every export, and records nothing for the attempt", async () => {
    for (const path of ["/api/admin-activity", "/api/admin-activity.csv", "/api/decisions", `/api/decisions.csv?from=${today()}&to=${today()}`]) {
      expect((await call(server.base, "GET", path, as(ADA))).status, path).toBe(403);
    }
    expect(await exportRows(server.base, as(BOSS))).toEqual([]);
  });

  it("browsing Settings → Activity is not an export", async () => {
    expect((await call(server.base, "GET", "/api/admin-activity", { ...as(BOSS), ...VIEW })).status).toBe(200);
    expect(await exportRows(server.base, as(BOSS))).toEqual([]);
  });

  it("records an Activity CSV export: who, when, which log, range, filters, rows, not truncated", async () => {
    const before = Date.now();
    const csv = await call(server.base, "GET", `/api/admin-activity.csv?from=${today()}&to=${today()}&who=ada`, as(BOSS));
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-disposition")).toMatch(/activity-.*\.csv/);
    const lines = csv.text.trim().split("\n");
    const [row] = await exportRows(server.base, as(BOSS));
    expect(row).toMatchObject({ type: "admin", who: BOSS, what: "audit", action: "audit.exported", target: { kind: "log", id: "activity", name: "activity.csv" } });
    expect(Date.parse(row.at)).toBeGreaterThanOrEqual(before - 1_000);
    expect(row.after).toMatchObject({ log: "activity", format: "csv", "filter.what": "all", "filter.who": "ada", rows: lines.length - 1, truncated: false });
    expect(row!.after!.from!.slice(0, 10)).toBe(today());
    expect(row!.after!.to!.slice(0, 10)).toBe(today());
  });

  it("records a JSON read that hit its limit as truncated", async () => {
    const list = await call(server.base, "GET", "/api/admin-activity?what=decisions&limit=1", as(BOSS));
    expect(list.status).toBe(200);
    expect(list.body.entries).toHaveLength(1);
    expect(list.body.total).toBeGreaterThan(1);
    const [row] = await exportRows(server.base, as(BOSS));
    expect(row!.target!.name).toBe("activity.json");
    expect(row.after).toMatchObject({ log: "activity", format: "json", "filter.what": "decisions", "filter.limit": 1, rows: 1, truncated: true });
    // the screen's Export JSON link: a download, recorded even with the view mark
    const download = await call(server.base, "GET", "/api/admin-activity?download=1&limit=5000", { ...as(BOSS), ...VIEW });
    expect(download.headers.get("content-disposition")).toMatch(/activity-.*\.json/);
    const [again] = await exportRows(server.base, as(BOSS));
    expect(again.after).toMatchObject({ format: "json", "filter.limit": 5000, truncated: false });
  });

  it("records decision-log exports, CSV and JSON", async () => {
    const csv = await call(server.base, "GET", `/api/decisions.csv?from=${today()}&to=${today()}`, as(BOSS));
    expect(csv.status).toBe(200);
    let [row] = await exportRows(server.base, as(BOSS));
    expect(row).toMatchObject({ who: BOSS, target: { id: "decisions", name: "decisions.csv" } });
    expect(row.after).toMatchObject({ log: "decisions", format: "csv", rows: csv.text.trim().split("\n").length - 1, truncated: false });
    const json = await call(server.base, "GET", "/api/decisions?limit=2", as(BOSS));
    expect(json.body.decisions).toHaveLength(2);
    [row] = await exportRows(server.base, as(BOSS));
    expect(row.after).toMatchObject({ log: "decisions", format: "json", "filter.limit": 2, rows: 2, truncated: true });
  });

  it("streamed the export rows (and the rest) to the collector, with its header", async () => {
    await expect.poll(() => received.flatMap((batch) => batch.records).filter((record) => JSON.parse(record.body.stringValue).action === "audit.exported").length, { timeout: 10_000 }).toBe(5);
    expect(received[0]!.headers["x-api-key"]).toBe(COLLECTOR_KEY);
    const exported = received.flatMap((batch) => batch.records).map((record) => JSON.parse(record.body.stringValue) as StreamedRow).filter((row) => row.action === "audit.exported");
    expect(exported.map((row) => `${row.after.log}.${row.after.format}:${row.after.truncated}`)).toEqual([
      "activity.csv:false", "activity.json:true", "activity.json:false", "decisions.csv:false", "decisions.json:true",
    ]);
    expect(exported[0]!.actor).toMatchObject({ kind: "session", email: BOSS });
  });
});

posixOnly("the desktop app keeps the activity log for its owner", () => {
  let server: Booted;
  const owner = "E".repeat(43);
  let phone = "";
  // Stand-in for Electron's private channel: hands the server its owner token.
  const prelude = `data:text/javascript,${encodeURIComponent(`
    import { EventEmitter } from 'node:events';
    const bus = new EventEmitter();
    Object.defineProperty(process, 'parentPort', { value: {
      on(event, fn) { bus.on(event, fn); queueMicrotask(() => fn({ data: { type: 'openmausbot:desktop-mutation-token', token: '${owner}' } })); },
      postMessage() {}
    }});
  `)}`;
  const me = { "x-chibi-desktop-owner": owner };

  beforeAll(async () => {
    const home = mkdtempSync(join(tmpdir(), "omb-audit-desktop-"));
    mkdirSync(join(home, "tmp"));
    const registry = new SessionRegistry({ file: join(home, "sessions.json") });
    phone = registry.issue({ label: "Paired phone", scopes: ["client"] }).token;
    registry.close();
    server = await boot(home, { OMB_DESKTOP_PARENT: "1" }, prelude);
  }, 60_000);

  afterAll(async () => {
    if (server) {
      await waitForExit(server.child, { signal: "SIGTERM" });
      await removeTempDir(server.home);
    }
  });

  it("records the owner's changes and exports, and shows them in Activity", async () => {
    const first = await call(server.base, "GET", "/api/admin-activity", { ...me, ...VIEW });
    expect(first.status).toBe(200);
    expect(first.body.recording).toBe(true);
    expect((await call(server.base, "PUT", "/api/config", me, { decisions: { retentionDays: 200 } })).status).toBe(200);
    const csv = await call(server.base, "GET", "/api/admin-activity.csv", me);
    expect(csv.status).toBe(200);
    await new Promise((r) => setTimeout(r, 150));
    const entries = (await call(server.base, "GET", "/api/admin-activity", { ...me, ...VIEW })).body.entries;
    expect(entries.find((entry) => entry.action === "config.update")).toMatchObject({ who: "This computer", changed: ["decisions.retentionDays"] });
    expect(entries.find((entry) => entry.action === "audit.exported")).toMatchObject({ who: "This computer", after: { log: "activity", format: "csv", truncated: false } });
  });

  it("still refuses a paired chat-only device", async () => {
    for (const path of ["/api/admin-activity", "/api/admin-activity.csv", "/api/decisions", "/api/decisions.csv"]) {
      expect((await call(server.base, "GET", path, { authorization: `Bearer ${phone}` })).status, path).toBe(403);
    }
  });
});
