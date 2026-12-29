// Streaming the audit trail to a SIEM: every decision-log row
// (decision-log.ts) and admin-activity row (admin-activity.ts) can also be
// sent, as it is written, to an OpenTelemetry collector over OTLP/HTTP
// (JSON logs) and/or to a syslog receiver (RFC 5424 over UDP, TCP or TLS).
//
// Off unless the environment turns it on:
//
//   OMB_AUDIT_OTLP_URL        OTLP/HTTP logs endpoint. A bare origin
//                             (https://collector:4318) gets /v1/logs added;
//                             any other path is used as given.
//   OMB_AUDIT_OTLP_HEADERS    Extra request headers, OpenTelemetry style:
//                             "name=value,name2=value2" (values may be
//                             percent-encoded). Typically an API key.
//   OMB_AUDIT_SYSLOG_URL      udp://host:514, tcp://host:601 or
//                             tls://host:6514 (RFC 5425, octet-counted).
//   OMB_AUDIT_SYSLOG_CA_FILE  PEM bundle to trust for tls:// (a private CA);
//                             the system roots are used otherwise.
//   OMB_AUDIT_SYSLOG_FACILITY 0-23, default 13 (log audit).
//
// A row is streamed exactly as it is written to disk, after the logs' own
// write-time redaction (redactSecrets for decisions, auditValues for admin
// activity), so a SIEM never sees more than the files on disk do. Header
// values and URL credentials are never printed.
//
// Fire-and-forget, like the logs themselves: `streamAuditRow` only pushes
// onto a bounded in-memory queue and returns. Sending runs on an unref'd
// timer with a timeout per request or connection; when a receiver is down
// the queue drops its oldest rows and counts them, so a SIEM outage never
// slows, blocks or fails a tool decision or an admin change.
import { readFileSync } from "node:fs";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { hostname } from "node:os";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

export type AuditStreamKind = "decision" | "admin";

export interface AuditStreamConfig {
  otlp?: { url: string; headers: Record<string, string> };
  syslog?: { protocol: "udp" | "tcp" | "tls"; host: string; port: number; ca?: string; facility: number };
}

/** Rows held while a receiver is slow or down; the oldest go first. */
export const AUDIT_STREAM_QUEUE_MAX = 1_000;
const OTLP_BATCH_MAX = 100;
const FLUSH_DELAY_MS = 1_000;
const REQUEST_TIMEOUT_MS = 5_000;
const SYSLOG_UDP_MAX_BYTES = 8_192;
const SYSLOG_TCP_MAX_BYTES = 64 * 1024;
const WARN_EVERY_MS = 60_000;

function parseHeaders(raw: string | undefined): Record<string, string> | null {
  const out: Record<string, string> = {};
  if (!raw?.trim()) return out;
  for (const part of raw.split(",")) {
    if (!part.trim()) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) return null;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      /* not percent-encoded; keep it as typed */
    }
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return null;
    out[name] = value;
  }
  return out;
}

/** What the environment asks for. Problems are returned, not thrown, so a
 * typo in a SIEM setting cannot stop the server from starting. */
export function auditStreamConfigFromEnv(env: NodeJS.ProcessEnv = process.env): { config: AuditStreamConfig; problems: string[] } {
  const config: AuditStreamConfig = {};
  const problems: string[] = [];
  const otlpRaw = env.OMB_AUDIT_OTLP_URL?.trim();
  if (otlpRaw) {
    let url: URL | null = null;
    try {
      url = new URL(otlpRaw);
    } catch {
      /* reported below */
    }
    const headers = parseHeaders(env.OMB_AUDIT_OTLP_HEADERS);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) problems.push("OMB_AUDIT_OTLP_URL must be an http:// or https:// URL");
    else if (url.username || url.password) problems.push("OMB_AUDIT_OTLP_URL must not carry a user name or password; use OMB_AUDIT_OTLP_HEADERS");
    else if (!headers) problems.push("OMB_AUDIT_OTLP_HEADERS must look like name=value,name2=value2");
    else {
      if (url.pathname === "/" || url.pathname === "") url.pathname = "/v1/logs";
      config.otlp = { url: url.toString(), headers };
    }
  }
  const syslogRaw = env.OMB_AUDIT_SYSLOG_URL?.trim();
  if (syslogRaw) {
    let url: URL | null = null;
    try {
      url = new URL(syslogRaw);
    } catch {
      /* reported below */
    }
    const protocol = url?.protocol.replace(/:$/, "");
    const facilityRaw = env.OMB_AUDIT_SYSLOG_FACILITY?.trim();
    const facility = facilityRaw ? Number(facilityRaw) : 13;
    if (!url || (protocol !== "udp" && protocol !== "tcp" && protocol !== "tls") || !url.hostname) {
      problems.push("OMB_AUDIT_SYSLOG_URL must look like udp://host:514, tcp://host:601 or tls://host:6514");
    } else if (url.username || url.password) {
      problems.push("OMB_AUDIT_SYSLOG_URL must not carry a user name or password");
    } else if (!Number.isInteger(facility) || facility < 0 || facility > 23) {
      problems.push("OMB_AUDIT_SYSLOG_FACILITY must be a whole number from 0 to 23");
    } else {
      const port = url.port ? Number(url.port) : protocol === "tls" ? 6514 : protocol === "tcp" ? 601 : 514;
      let ca: string | undefined;
      const caFile = env.OMB_AUDIT_SYSLOG_CA_FILE?.trim();
      if (caFile && protocol === "tls") {
        try {
          ca = readFileSync(caFile, "utf8");
        } catch {
          problems.push("OMB_AUDIT_SYSLOG_CA_FILE could not be read");
          return { config, problems };
        }
      }
      config.syslog = { protocol, host: url.hostname.replace(/^\[|\]$/g, ""), port, ...(ca ? { ca } : {}), facility };
    }
  }
  return { config, problems };
}

/** Where a row goes, said without its credentials: scheme, host and port. */
export function describeAuditStream(config: AuditStreamConfig): string[] {
  const out: string[] = [];
  if (config.otlp) {
    const url = new URL(config.otlp.url);
    out.push(`OTLP ${url.protocol}//${url.host}${url.pathname}`);
  }
  if (config.syslog) out.push(`syslog ${config.syslog.protocol}://${config.syslog.host}:${config.syslog.port}`);
  return out;
}

interface QueuedRow {
  kind: AuditStreamKind;
  at: string;
  row: Record<string, unknown>;
}

// ── formats ─────────────────────────────────────────────────────────────

/** RFC 5424 severity: a declined tool call reads as a warning, an admin
 * change as a notice, every other decision as information. */
function severity(item: QueuedRow): { number: number; text: string; syslog: number } {
  if (item.kind === "admin") return { number: 10, text: "NOTICE", syslog: 5 };
  const decision = item.row.decision;
  if (decision === "user-denied" || decision === "review-would-deny") return { number: 13, text: "WARN", syslog: 4 };
  return { number: 9, text: "INFO", syslog: 6 };
}

const eventName = (item: QueuedRow) =>
  item.kind === "admin" ? `atomic.admin.${String(item.row.action ?? "action")}` : `atomic.decision.${String(item.row.decision ?? "decision")}`;

function toNanos(at: string): string {
  const ms = Date.parse(at);
  return (BigInt(Number.isFinite(ms) ? ms : Date.now()) * 1_000_000n).toString();
}

const str = (key: string, value: unknown) => ({ key, value: { stringValue: String(value) } });

/** One OTLP/HTTP JSON ExportLogsServiceRequest for a batch of rows. */
export function otlpPayload(items: readonly QueuedRow[], resource: { host: string; version?: string }): unknown {
  return {
    resourceLogs: [{
      resource: {
        attributes: [
          str("service.name", "atomic"),
          ...(resource.version ? [str("service.version", resource.version)] : []),
          str("host.name", resource.host),
        ],
      },
      scopeLogs: [{
        scope: { name: "atomic.audit" },
        logRecords: items.map((item) => {
          const level = severity(item);
          const attributes = [str("event.name", eventName(item)), str("atomic.audit.kind", item.kind)];
          for (const key of ["decision", "source", "tool", "botId", "threadId", "category", "action"] as const) {
            if (typeof item.row[key] === "string" && item.row[key]) attributes.push(str(`atomic.${key}`, item.row[key]));
          }
          return {
            timeUnixNano: toNanos(item.at),
            observedTimeUnixNano: toNanos(new Date().toISOString()),
            severityNumber: level.number,
            severityText: level.text,
            body: { stringValue: JSON.stringify(item.row) },
            attributes,
          };
        }),
      }],
    }],
  };
}

/** RFC 5424 header fields are printable US-ASCII without spaces. */
const headerField = (value: string, max: number) => (value.replace(/[^\x21-\x7e]/g, "").slice(0, max) || "-");

/** One RFC 5424 message: `<PRI>1 TIME HOST atomic PROCID MSGID - JSON`. */
export function syslogMessage(item: QueuedRow, facility: number, host: string, procId = String(process.pid)): string {
  const pri = facility * 8 + severity(item).syslog;
  const at = Number.isFinite(Date.parse(item.at)) ? new Date(item.at).toISOString() : new Date().toISOString();
  return `<${pri}>1 ${at} ${headerField(host, 255)} atomic ${headerField(procId, 128)} ${item.kind === "admin" ? "admin" : "decision"} - ${JSON.stringify(item.row)}`;
}

function clip(text: string, maxBytes: number): Buffer {
  const bytes = Buffer.from(text, "utf8");
  return bytes.length <= maxBytes ? bytes : bytes.subarray(0, maxBytes);
}

// ── the stream ──────────────────────────────────────────────────────────

export interface AuditStreamStats {
  queued: number;
  sent: number;
  dropped: number;
  failed: number;
}

export interface AuditStreamOptions {
  version?: string;
  fetch?: typeof fetch;
  warn?: (line: string) => void;
  timeoutMs?: number;
  flushDelayMs?: number;
}

export class AuditStream {
  private queue: QueuedRow[] = [];
  private timer: NodeJS.Timeout | null = null;
  private sending: Promise<void> | null = null;
  private socket: Socket | null = null;
  private socketReady = false;
  private udp: UdpSocket | null = null;
  private lastWarn = 0;
  readonly stats: AuditStreamStats = { queued: 0, sent: 0, dropped: 0, failed: 0 };
  private readonly host = hostname();

  readonly config: AuditStreamConfig;
  private readonly options: AuditStreamOptions;

  constructor(config: AuditStreamConfig, options: AuditStreamOptions = {}) {
    this.config = config;
    this.options = options;
  }

  get enabled(): boolean {
    return Boolean(this.config.otlp || this.config.syslog);
  }

  /** Queue one row, already redacted by the log that wrote it. Never
   * throws, never waits. */
  push(kind: AuditStreamKind, row: Record<string, unknown>): void {
    if (!this.enabled) return;
    try {
      this.queue.push({ kind, at: typeof row.at === "string" ? row.at : new Date().toISOString(), row });
      this.stats.queued += 1;
      while (this.queue.length > AUDIT_STREAM_QUEUE_MAX) {
        this.queue.shift();
        this.stats.dropped += 1;
      }
      this.schedule();
    } catch {
      /* the stream must never take down the row it carries */
    }
  }

  private schedule(): void {
    if (this.timer || this.sending) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, this.options.flushDelayMs ?? FLUSH_DELAY_MS);
    this.timer.unref?.();
  }

  private warn(line: string): void {
    const now = Date.now();
    if (now - this.lastWarn < WARN_EVERY_MS) return;
    this.lastWarn = now;
    (this.options.warn ?? ((text: string) => console.warn(text)))(`audit stream: ${line}`);
  }

  /** Send what is queued now. Resolves once it has been tried; never rejects. */
  drain(): Promise<void> {
    if (this.sending) return this.sending;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.sending = (async () => {
      while (this.queue.length) {
        const batch = this.queue.splice(0, OTLP_BATCH_MAX);
        const results = await Promise.all([
          this.config.otlp ? this.sendOtlp(batch) : Promise.resolve(true),
          this.config.syslog ? this.sendSyslog(batch) : Promise.resolve(true),
        ]);
        if (results.every(Boolean)) this.stats.sent += batch.length;
        else this.stats.failed += batch.length;
      }
    })().catch(() => {
      /* never rejects */
    }).finally(() => {
      this.sending = null;
      if (this.queue.length) this.schedule();
    });
    return this.sending;
  }

  private async sendOtlp(batch: readonly QueuedRow[]): Promise<boolean> {
    const otlp = this.config.otlp!;
    try {
      const res = await (this.options.fetch ?? fetch)(otlp.url, {
        method: "POST",
        redirect: "error",
        headers: { ...otlp.headers, "content-type": "application/json" },
        body: JSON.stringify(otlpPayload(batch, { host: this.host, ...(this.options.version ? { version: this.options.version } : {}) })),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
      void res.body?.cancel().catch(() => {});
      if (!res.ok) {
        this.warn(`the OTLP collector answered ${res.status}; ${batch.length} row(s) not delivered`);
        return false;
      }
      return true;
    } catch (error) {
      this.warn(`the OTLP collector could not be reached (${error instanceof Error ? error.name : "error"}); ${batch.length} row(s) not delivered`);
      return false;
    }
  }

  private async sendSyslog(batch: readonly QueuedRow[]): Promise<boolean> {
    const syslog = this.config.syslog!;
    const lines = batch.map((item) => syslogMessage(item, syslog.facility, this.host));
    try {
      if (syslog.protocol === "udp") {
        this.udp ??= createSocket(syslog.host.includes(":") ? "udp6" : "udp4");
        this.udp.unref();
        const udp = this.udp;
        await Promise.all(lines.map((line) => new Promise<void>((resolve, reject) => {
          udp.send(clip(line, SYSLOG_UDP_MAX_BYTES), syslog.port, syslog.host, (error) => (error ? reject(error) : resolve()));
        })));
        return true;
      }
      const socket = await this.stream();
      // RFC 5425 / RFC 6587 octet counting: "<length> <message>".
      const frames = Buffer.concat(lines.map((line) => {
        const message = clip(line, SYSLOG_TCP_MAX_BYTES);
        return Buffer.concat([Buffer.from(`${message.length} `), message]);
      }));
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout")), this.options.timeoutMs ?? REQUEST_TIMEOUT_MS);
        timer.unref?.();
        socket.write(frames, (error) => {
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        });
      });
      return true;
    } catch (error) {
      this.dropSocket();
      this.warn(`the syslog receiver ${syslog.host}:${syslog.port} could not be reached (${error instanceof Error ? error.message.slice(0, 80) : "error"}); ${batch.length} row(s) not delivered`);
      return false;
    }
  }

  private dropSocket(): void {
    this.socket?.destroy();
    this.socket = null;
    this.socketReady = false;
  }

  /** The TCP or TLS connection, opened on first use and again after a failure. */
  private stream(): Promise<Socket> {
    if (this.socket && this.socketReady && !this.socket.destroyed) return Promise.resolve(this.socket);
    this.dropSocket();
    const syslog = this.config.syslog!;
    return new Promise<Socket>((resolve, reject) => {
      const timeout = this.options.timeoutMs ?? REQUEST_TIMEOUT_MS;
      const ready = "secureConnect";
      const socket = syslog.protocol === "tls"
        ? tlsConnect({ host: syslog.host, port: syslog.port, servername: syslog.host, ...(syslog.ca ? { ca: syslog.ca } : {}) })
        : netConnect({ host: syslog.host, port: syslog.port });
      this.socket = socket;
      socket.unref();
      socket.setTimeout(timeout);
      const fail = (error: Error) => {
        if (this.socket === socket) this.dropSocket();
        reject(error);
      };
      socket.once("timeout", () => fail(new Error("timeout")));
      socket.once("error", fail);
      socket.once(syslog.protocol === "tls" ? ready : "connect", () => {
        socket.setTimeout(0);
        socket.removeListener("error", fail);
        socket.on("error", () => {
          if (this.socket === socket) this.dropSocket();
        });
        socket.on("close", () => {
          if (this.socket === socket) this.dropSocket();
        });
        this.socketReady = true;
        resolve(socket);
      });
    });
  }

  /** Shutdown: try what is queued, for at most `deadlineMs`, then let go. */
  async close(deadlineMs = 2_000): Promise<void> {
    if (!this.enabled) return;
    await Promise.race([this.drain(), new Promise<void>((resolve) => setTimeout(resolve, deadlineMs).unref?.())]);
    this.dropSocket();
    try {
      this.udp?.close();
    } catch {
      /* already closed */
    }
    this.udp = null;
  }
}

// ── the process-wide stream the logs feed ───────────────────────────────

let current: AuditStream | null = null;

/** The server turns streaming on once at start (and tests swap it). */
export function setAuditStream(stream: AuditStream | null): void {
  current = stream;
}

export function auditStream(): AuditStream | null {
  return current;
}

/** Called by appendDecision and appendAdminAction with the redacted row. */
export function streamAuditRow(kind: AuditStreamKind, row: object): void {
  current?.push(kind, row as Record<string, unknown>);
}

/** Read the environment and start streaming when it asks for it. Returns
 * lines for the server log: where rows go (no credentials), or what was
 * wrong with the settings. */
export function startAuditStreamFromEnv(env: NodeJS.ProcessEnv = process.env, options: { version?: string } = {}): string[] {
  const { config, problems } = auditStreamConfigFromEnv(env);
  const version = options.version ?? env.OMB_APP_VERSION?.trim();
  const stream = new AuditStream(config, version ? { version } : {});
  setAuditStream(stream.enabled ? stream : null);
  return [
    ...problems.map((problem) => `audit stream: ${problem}; that destination is off`),
    ...(stream.enabled ? [`audit stream: sending decision and admin activity rows to ${describeAuditStream(config).join(" and ")}`] : []),
  ];
}
