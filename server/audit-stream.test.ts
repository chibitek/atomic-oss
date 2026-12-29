// The SIEM stream (audit-stream.ts): off unless the environment turns it on,
// OTLP/HTTP JSON logs and RFC 5424 syslog when it does, redacted on the way
// out, and never in the way: a collector that is down, slow or refusing
// cannot hold up the decision or admin change being logged.
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { appendAdminAction, flushAdminActivity, auditExportRow } from "./admin-activity.ts";
import {
  AUDIT_STREAM_QUEUE_MAX,
  AuditStream,
  auditStream,
  auditStreamConfigFromEnv,
  describeAuditStream,
  otlpPayload,
  setAuditStream,
  startAuditStreamFromEnv,
  syslogMessage,
} from "./audit-stream.ts";
import { appendDecision, flushDecisionLog } from "./decision-log.ts";

interface LogRecord { timeUnixNano: string; severityText: string; body: { stringValue: string }; attributes: Array<{ key: string; value: { stringValue: string } }> }
interface OtlpBody { resourceLogs: Array<{ resource: { attributes: LogRecord["attributes"] }; scopeLogs: Array<{ logRecords: LogRecord[] }> }> }

const SECRET = "sk-ant-api03-stream-fixture-secret-0123456789abcdef";
const HEADER_SECRET = "fixture-collector-key-not-real";

afterEach(async () => {
  await auditStream()?.close(200);
  setAuditStream(null);
});

function collector(handler?: (req: IncomingMessage, body: string) => number | "hang"): Promise<{ server: Server; url: string; bodies: Array<{ headers: IncomingMessage["headers"]; body: OtlpBody }> }> {
  const bodies: Array<{ headers: IncomingMessage["headers"]; body: OtlpBody }> = [];
  const server = createHttpServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const status = handler?.(req, text) ?? 200;
      if (status === "hang") return;
      bodies.push({ headers: req.headers, body: JSON.parse(text) });
      res.writeHead(status, { "content-type": "application/json" }).end("{}");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const address = server.address() as { port: number };
    resolve({ server, url: `http://127.0.0.1:${address.port}`, bodies });
  }));
}

describe("configuration", () => {
  it("is off with nothing set", () => {
    expect(auditStreamConfigFromEnv({})).toEqual({ config: {}, problems: [] });
    expect(startAuditStreamFromEnv({})).toEqual([]);
    expect(auditStream()).toBeNull();
  });

  it("reads OTLP and syslog settings, adding /v1/logs to a bare collector origin", () => {
    const { config, problems } = auditStreamConfigFromEnv({
      OMB_AUDIT_OTLP_URL: "https://collector.example.test:4318",
      OMB_AUDIT_OTLP_HEADERS: `x-api-key=${HEADER_SECRET},dd-source=atomic%20audit`,
      OMB_AUDIT_SYSLOG_URL: "tls://siem.example.test",
      OMB_AUDIT_SYSLOG_FACILITY: "16",
    });
    expect(problems).toEqual([]);
    expect(config.otlp).toEqual({ url: "https://collector.example.test:4318/v1/logs", headers: { "x-api-key": HEADER_SECRET, "dd-source": "atomic audit" } });
    expect(config.syslog).toEqual({ protocol: "tls", host: "siem.example.test", port: 6514, facility: 16 });
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_OTLP_URL: "http://c.test:4318/custom/logs" }).config.otlp?.url).toBe("http://c.test:4318/custom/logs");
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: "udp://10.0.0.5" }).config.syslog?.port).toBe(514);
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: "tcp://10.0.0.5" }).config.syslog?.port).toBe(601);
  });

  it("disables syslog when the requested trust file is unavailable or the URL carries credentials", () => {
    const missing = auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: "tls://siem.example.test", OMB_AUDIT_SYSLOG_CA_FILE: "/nonexistent-atomic-audit-ca.pem" });
    expect(missing.config.syslog).toBeUndefined();
    expect(missing.problems).toContain("OMB_AUDIT_SYSLOG_CA_FILE could not be read");
    const credentials = auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: "tls://user:password@siem.example.test" });
    expect(credentials.config.syslog).toBeUndefined();
    expect(credentials.problems).toHaveLength(1);
  });

  it("names where rows go without credentials, and reports bad settings instead of failing", () => {
    const lines = startAuditStreamFromEnv({ OMB_AUDIT_OTLP_URL: "https://collector.example.test/v1/logs?key=abc", OMB_AUDIT_OTLP_HEADERS: `authorization=Bearer ${HEADER_SECRET}` });
    expect(lines.join("\n")).toContain("OTLP https://collector.example.test/v1/logs");
    expect(lines.join("\n")).not.toContain(HEADER_SECRET);
    expect(lines.join("\n")).not.toContain("key=abc");
    const bad = auditStreamConfigFromEnv({
      OMB_AUDIT_OTLP_URL: "ftp://nope",
      OMB_AUDIT_SYSLOG_URL: "http://wrong:514",
    });
    expect(bad.config).toEqual({});
    expect(bad.problems).toHaveLength(2);
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_OTLP_URL: "https://user:pw@c.test" }).problems[0]).toMatch(/user name or password/);
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_OTLP_URL: "https://c.test", OMB_AUDIT_OTLP_HEADERS: "no-equals-sign" }).problems[0]).toMatch(/HEADERS/);
    expect(auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: "udp://h", OMB_AUDIT_SYSLOG_FACILITY: "24" }).problems[0]).toMatch(/FACILITY/);
    expect(describeAuditStream({ syslog: { protocol: "udp", host: "h", port: 514, facility: 13 } })).toEqual(["syslog udp://h:514"]);
  });
});

describe("formats", () => {
  const decision = { kind: "decision" as const, at: "2026-11-15T12:00:00.000Z", row: { at: "2026-11-15T12:00:00.000Z", threadId: "t1", tool: "Bash", decision: "user-denied", source: "user" } };
  const admin = { kind: "admin" as const, at: "2026-11-15T12:00:01.000Z", row: { at: "2026-11-15T12:00:01.000Z", category: "audit", action: "audit.exported", actor: { kind: "loopback" } } };

  it("builds an OTLP ExportLogsServiceRequest", () => {
    const payload = otlpPayload([decision, admin], { host: "box", version: "0.1.0" }) as OtlpBody;
    const resource = payload.resourceLogs[0].resource.attributes;
    expect(resource).toContainEqual({ key: "service.name", value: { stringValue: "atomic" } });
    const [first, second] = payload.resourceLogs[0].scopeLogs[0].logRecords;
    expect(first.timeUnixNano).toBe(`${Date.parse("2026-11-15T12:00:00.000Z")}000000`);
    expect(first.severityText).toBe("WARN");
    expect(first.attributes).toContainEqual({ key: "event.name", value: { stringValue: "atomic.decision.user-denied" } });
    expect(JSON.parse(first.body.stringValue)).toEqual(decision.row);
    expect(second.severityText).toBe("NOTICE");
    expect(second.attributes).toContainEqual({ key: "event.name", value: { stringValue: "atomic.admin.audit.exported" } });
  });

  it("writes RFC 5424 lines", () => {
    // facility 13 (log audit) × 8 + severity 4 (warning)
    expect(syslogMessage(decision, 13, "my host", "42")).toBe(`<108>1 2026-11-15T12:00:00.000Z myhost atomic 42 decision - ${JSON.stringify(decision.row)}`);
    expect(syslogMessage(admin, 13, "box", "42")).toMatch(/^<109>1 2026-11-15T12:00:01.000Z box atomic 42 admin - \{/);
  });
});

describe("delivery", () => {
  it("sends decision and admin rows to an OTLP collector, redacted, with the configured headers", async () => {
    const sink = await collector();
    try {
      const data = mkdtempSync(join(tmpdir(), "omb-stream-"));
      startAuditStreamFromEnv({ OMB_AUDIT_OTLP_URL: sink.url, OMB_AUDIT_OTLP_HEADERS: `x-api-key=${HEADER_SECRET}` });
      appendDecision(data, { threadId: "t1", tool: "Bash", summary: `curl -H "x-api-key: ${SECRET}" https://api.example.test`, decision: "user-approved", source: "user", actor: { kind: "loopback" } });
      appendAdminAction(data, { category: "engine", action: "engine.update", changed: ["anthropic.key"], before: { "anthropic.key": null }, after: { "anthropic.key": SECRET }, actor: { kind: "loopback" } });
      appendAdminAction(data, { ...auditExportRow({ log: "activity", format: "csv", rows: 3, truncated: false }), actor: { kind: "loopback" } });
      await Promise.all([flushDecisionLog(data), flushAdminActivity(data)]);
      await auditStream()!.drain();
      const records = sink.bodies.flatMap((entry) => entry.body.resourceLogs[0].scopeLogs[0].logRecords);
      expect(records).toHaveLength(3);
      expect(sink.bodies[0]!.headers["x-api-key"]).toBe(HEADER_SECRET);
      expect(sink.bodies[0]!.headers["content-type"]).toBe("application/json");
      const sent = JSON.stringify(sink.bodies);
      expect(sent).not.toContain(SECRET);
      expect(sent).toContain("[hidden]"); // the admin row's key, as auditValues wrote it
      expect(sent).toContain("«redacted"); // the decision summary's key, as redactSecrets wrote it
      const exported = records.find((record) => JSON.parse(record.body.stringValue).action === "audit.exported");
      expect(JSON.parse(exported!.body.stringValue).after).toEqual({ log: "activity", format: "csv", rows: 3, truncated: false });
      expect(auditStream()!.stats).toMatchObject({ sent: 3, dropped: 0, failed: 0 });
      // what went to the SIEM is what is on disk
      const onDisk = readFileSync(join(data, "decisions", readdirSync(join(data, "decisions"))[0]!), "utf8");
      expect(onDisk).not.toContain(SECRET);
    } finally {
      sink.server.close();
    }
  });

  it("does not follow a collector redirect with audit rows or headers", async () => {
    const destination = await collector();
    const redirect = createHttpServer((_req, res) => res.writeHead(307, { location: destination.url }).end());
    await new Promise<void>((resolve) => redirect.listen(0, "127.0.0.1", resolve));
    const port = (redirect.address() as { port: number }).port;
    const stream = new AuditStream({ otlp: { url: `http://127.0.0.1:${port}`, headers: { "x-api-key": HEADER_SECRET } } }, { warn: () => {} });
    try {
      stream.push("decision", { at: new Date().toISOString(), decision: "user-approved" });
      await stream.drain();
      expect(stream.stats.failed).toBe(1);
      expect(destination.bodies).toHaveLength(0);
    } finally {
      await stream.close(100);
      redirect.closeAllConnections();
      redirect.close();
      destination.server.close();
    }
  });

  it("is off by default: nothing is sent when the environment names no collector", async () => {
    const sink = await collector();
    try {
      const data = mkdtempSync(join(tmpdir(), "omb-stream-off-"));
      startAuditStreamFromEnv({});
      appendDecision(data, { threadId: "t1", tool: "Read", decision: "auto-approved", source: "full-access" });
      await flushDecisionLog(data);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sink.bodies).toHaveLength(0);
      expect(auditStream()).toBeNull();
    } finally {
      sink.server.close();
    }
  });

  it("never holds up the log when the collector hangs, refuses, or is not there", async () => {
    const hanging = await collector(() => "hang");
    try {
      const data = mkdtempSync(join(tmpdir(), "omb-stream-down-"));
      const warnings: string[] = [];
      const stream = new AuditStream(auditStreamConfigFromEnv({ OMB_AUDIT_OTLP_URL: hanging.url, OMB_AUDIT_OTLP_HEADERS: `x-api-key=${HEADER_SECRET}` }).config, { warn: (line) => warnings.push(line), timeoutMs: 200, flushDelayMs: 5 });
      setAuditStream(stream);
      const started = performance.now();
      for (let index = 0; index < 50; index += 1) appendDecision(data, { threadId: "t1", tool: "Bash", decision: "auto-approved", source: "full-access" });
      // Queuing is synchronous and cheap; nothing waited for the collector.
      expect(performance.now() - started).toBeLessThan(100);
      await flushDecisionLog(data);
      expect(readFileSync(join(data, "decisions", readdirSync(join(data, "decisions"))[0]!), "utf8").trim().split("\n")).toHaveLength(50);
      await stream.drain();
      expect(stream.stats.failed).toBe(50);
      expect(warnings.join("\n")).toMatch(/could not be reached/);
      expect(warnings.join("\n")).not.toContain(HEADER_SECRET);

      // refused (500) and unreachable (closed port) count as failures, never throw
      const refusing = await collector(() => 500);
      const refused = new AuditStream({ otlp: { url: refusing.url, headers: {} } }, { warn: () => {}, timeoutMs: 200, flushDelayMs: 5 });
      refused.push("decision", { at: new Date().toISOString(), decision: "auto-approved" });
      await refused.drain();
      expect(refused.stats.failed).toBe(1);
      refusing.server.close();
      const nowhere = new AuditStream({ otlp: { url: "http://127.0.0.1:9/v1/logs", headers: {} }, syslog: { protocol: "tcp", host: "127.0.0.1", port: 9, facility: 13 } }, { warn: () => {}, timeoutMs: 200, flushDelayMs: 5 });
      expect(() => nowhere.push("admin", { at: new Date().toISOString(), action: "config.update" })).not.toThrow();
      await nowhere.drain();
      expect(nowhere.stats.failed).toBe(1);
      await nowhere.close(100);
    } finally {
      hanging.server.closeAllConnections();
      hanging.server.close();
    }
  });

  it("keeps a bounded queue, dropping the oldest rows", async () => {
    const stream = new AuditStream({ otlp: { url: "http://127.0.0.1:9/v1/logs", headers: {} } }, { warn: () => {}, timeoutMs: 100, flushDelayMs: 60_000 });
    for (let index = 0; index < AUDIT_STREAM_QUEUE_MAX + 25; index += 1) stream.push("decision", { at: new Date().toISOString(), n: index });
    expect(stream.stats.dropped).toBe(25);
    expect(stream.stats.queued).toBe(AUDIT_STREAM_QUEUE_MAX + 25);
    await stream.close(500);
  });

  it("sends RFC 5424 over UDP and octet-counted over TCP", async () => {
    const udp = createSocket("udp4");
    const datagrams: string[] = [];
    udp.on("message", (message) => datagrams.push(message.toString("utf8")));
    await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
    let tcpText = "";
    const tcp: TcpServer = createTcpServer((socket) => socket.on("data", (chunk) => (tcpText += chunk)));
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    try {
      const overUdp = new AuditStream(auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: `udp://127.0.0.1:${udp.address().port}` }).config, { flushDelayMs: 5 });
      overUdp.push("decision", { at: "2026-11-15T12:00:00.000Z", decision: "user-approved", summary: "echo dummy" });
      await overUdp.drain();
      await expect.poll(() => datagrams.length).toBe(1);
      expect(datagrams[0]).toMatch(/^<110>1 2026-11-15T12:00:00.000Z \S+ atomic \d+ decision - \{/);
      await overUdp.close(100);

      const overTcp = new AuditStream(auditStreamConfigFromEnv({ OMB_AUDIT_SYSLOG_URL: `tcp://127.0.0.1:${(tcp.address() as { port: number }).port}` }).config, { flushDelayMs: 5 });
      overTcp.push("admin", { at: "2026-11-15T12:00:01.000Z", category: "audit", action: "audit.exported" });
      overTcp.push("admin", { at: "2026-11-15T12:00:02.000Z", category: "config", action: "config.update" });
      await overTcp.drain();
      await expect.poll(() => (tcpText.match(/atomic \d+ admin -/g) ?? []).length).toBe(2);
      // "<length> <message>" frames, back to back
      const frame = /^(\d+) /.exec(tcpText)!;
      const first = tcpText.slice(frame[0].length, frame[0].length + Number(frame[1]));
      expect(first).toMatch(/^<109>1 2026-11-15T12:00:01.000Z .*"audit.exported"\}$/);
      expect(overTcp.stats).toMatchObject({ sent: 2, failed: 0 });
      await overTcp.close(100);
    } finally {
      udp.close();
      tcp.close();
    }
  });
});
