import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CirclePower,
  ClipboardPaste,
  FlaskConical,
  Globe,
  Loader2,
  Pencil,
  Plus,
  PlugZap,
  RefreshCw,
  ServerCog,
  Trash2,
} from "lucide-react";

import { cn } from "@/lib/cn";
import { claudeUserMcpEnabled } from "@/lib/feature-flags";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { updateMcpServers } from "@/lib/mcp-servers";
import { api, useStore, type ConfigStatus } from "@/state/store";

import { MCP_REMOTE_PACKAGE } from "../../shared/mcp-featured";
import type { ThreatScanResult } from "../../shared/threat-scan";
import { McpRemoteOptions } from "./McpRemoteOptions";
import { McpImportDetected } from "./McpImportDetected";
import { ThreatScanVerdict, threatScanOf } from "./ThreatScanVerdict";
import { Switch } from "./SettingsPrimitives";
import { usePersonalConnections } from "@/lib/personal-bot";

/** A server this computer starts (a command) or one reached at a URL —
 * the two shapes the server stores. Secrets arrive as names only. */
interface StdioMcpListing {
  name: string;
  command: string;
  args: string[];
  envKeys: string[];
  enabled: boolean;
  /** Tools the server marks read-only skip the approval card (absent: on). */
  autoAllowReadOnly?: boolean;
}
interface RemoteMcpListing {
  name: string;
  type: "http" | "sse";
  url: string;
  headerKeys: string[];
  enabled: boolean;
  autoAllowReadOnly?: boolean;
}
/** managedBy: the enrolled organisation has not approved this server, so it
 * stays configured but never reaches bots. */
export type McpServerListing = (StdioMcpListing | RemoteMcpListing) & {
  managedBy?: string;
  /** The server's own calm notice that this person cannot use it yet (Nexus
   * "being set up for your organization"), shown as-is. Bots skip it until Test succeeds. */
  unavailable?: string;
  /** Sign-in state when the server last asked for a browser sign-in during a
   * background start: bots skip it (backing off 1m, 5m, 30m, 2h, then
   * stopping) and only Reconnect or Test here may open a browser. chibitekSignIn: signed in by Atomic's own Chibitek sign-in (Nexus, Mochii). */
  auth?: McpAuthListing; chibitekSignIn?: { name: string };
  /** Env or header names whose values sit in this computer's OS secure
   * store (Keychain, Windows DPAPI). Names only, never values. */
  secureKeys?: string[];
  /** Why the server will not start until the person acts: a command-line
   * token the upgrade moved to secure storage, or a stored secret missing
   * from this computer. */
  needsFix?: "token-argument" | "missing-secret";
  /** Ids of the moved command-line tokens (`<token #1 …>` in args). */
  parkedArgs?: string[];
};

/** Where new MCP secrets go on the computer running Atomic. */
export type McpSecretStorage = "os" | "plaintext" | "unavailable" | "insecure";

export interface McpAuthListing {
  status: "backoff" | "needs-reconnect";
  failures: number;
  retryAt?: number;
}

/** The line under a server that is waiting on a sign-in. */
export function mcpAuthMessage(auth: McpAuthListing, now = Date.now()): { key: LocaleKey; params?: Record<string, string | number> } {
  if (auth.status === "needs-reconnect") return { key: "mcp.auth.stopped" };
  if (auth.retryAt === undefined || auth.retryAt <= now) return { key: "mcp.auth.retryNextTurn" };
  const minutes = Math.max(1, Math.ceil((auth.retryAt - now) / 60_000));
  return minutes === 1 ? { key: "mcp.auth.retryInOne" } : { key: "mcp.auth.retryInMany", params: { minutes } };
}

export function isRemoteMcpListing(server: McpServerListing): server is RemoteMcpListing {
  return "url" in server;
}

type McpTransport = "stdio" | "remote";

export interface McpDraft {
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  env: string;
  type: "oauth" | "http" | "sse";
  url: string;
  headers: string;
}

interface ProbeResult {
  ok: boolean;
  tools?: Array<{ name: string; description?: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>;
  error?: string;
  /** Atomic's threat scan of the announced tools, when it found anything. */
  threatScan?: ThreatScanResult;
}

/** What Atomic's threat scan said about the last add or switch-on: a block
 * that stopped it (with the way to go ahead anyway), or findings worth
 * reading on one that went through. */
interface ThreatNotice {
  scans: ThreatScanResult[];
  blocked: boolean;
  anyway?: { label: "threatScan.addAnyway" | "threatScan.enableAnyway"; run: () => Promise<void> };
}

function threatNotes(result: { threatScan?: ThreatScanResult; threatScans?: Record<string, ThreatScanResult> }): ThreatScanResult[] {
  return [...(result.threatScan ? [result.threatScan] : []), ...Object.values(result.threatScans ?? {})];
}

interface McpMessage {
  key: LocaleKey;
  params?: Record<string, string | number>;
}

export const EMPTY_DRAFT: McpDraft = { name: "", transport: "remote", command: "", args: "", env: "", type: "oauth", url: "", headers: "" };
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

export function parseMcpArguments(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function parseMcpEnvironment(
  value: string,
  savedKeys: readonly string[] = [],
): { ok: true; env: Record<string, string | true> } | { ok: false; error: McpMessage } {
  const saved = new Set(savedKeys);
  const env: Record<string, string | true> = {};
  for (const original of value.split(/\r?\n/)) {
    const line = original.trim();
    if (!line) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) return { ok: false, error: { key: "mcp.env.useKeyValue", params: { line } } };
    const key = line.slice(0, equals).trim();
    const secret = line.slice(equals + 1);
    if (!ENV_NAME.test(key)) return { ok: false, error: { key: "mcp.env.invalidName", params: { key } } };
    if (Object.hasOwn(env, key)) return { ok: false, error: { key: "mcp.env.duplicate", params: { key } } };
    env[key] = secret === "" && saved.has(key) ? true : secret;
  }
  return { ok: true, env };
}

/** `Name: value` per line, the way headers are written everywhere. A blank
 * value beside a saved header keeps the saved value, as with env above. */
export function parseMcpHeaders(
  value: string,
  savedKeys: readonly string[] = [],
): { ok: true; headers: Record<string, string | true> } | { ok: false; error: McpMessage } {
  const saved = new Set(savedKeys);
  const headers: Record<string, string | true> = {};
  for (const original of value.split(/\r?\n/)) {
    const line = original.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return { ok: false, error: { key: "mcp.headers.useColon", params: { line } } };
    const key = line.slice(0, colon).trim();
    const secret = line.slice(colon + 1).trim();
    if (!HEADER_NAME.test(key)) return { ok: false, error: { key: "mcp.headers.invalidName", params: { key } } };
    if (Object.hasOwn(headers, key)) return { ok: false, error: { key: "mcp.headers.duplicate", params: { key } } };
    headers[key] = secret === "" && saved.has(key) ? true : secret;
  }
  return { ok: true, headers };
}

function probeToolsLabel(tools: ProbeResult["tools"]): string {
  if (!tools?.length) return t("mcp.probe.noTools");
  const names = tools.map((tool) => tool.name).join(", ");
  return tools.length === 1
    ? t("mcp.probe.toolsOne", { names })
    : t("mcp.probe.toolsMany", { count: tools.length, names });
}

/** The tools a probe says are read-only, by the same rule the server uses:
 * readOnlyHint true and not destructive. */
export function readOnlyProbeTools(tools: ProbeResult["tools"]): string[] {
  return (tools ?? [])
    .filter((tool) => tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true)
    .map((tool) => tool.name);
}

export function draftFor(server: McpServerListing): McpDraft {
  // Values are intentionally never returned by the server. A blank value
  // beside an existing key is a write-only “keep saved value” placeholder.
  if (isRemoteMcpListing(server)) {
    return {
      ...EMPTY_DRAFT,
      name: server.name,
      transport: "remote",
      type: server.type,
      url: server.url,
      headers: server.headerKeys.map((key) => `${key}: `).join("\n"),
    };
  }
  if (server.command === "npx" && server.args.length === 3 && server.args[0] === "-y"
    && server.args[1] === MCP_REMOTE_PACKAGE && server.envKeys.length === 0) {
    return { ...EMPTY_DRAFT, name: server.name, url: server.args[2] };
  }
  return {
    ...EMPTY_DRAFT,
    transport: "stdio",
    name: server.name,
    command: server.command,
    args: server.args.join("\n"),
    env: server.envKeys.map((key) => `${key}=`).join("\n"),
  };
}

/** The request body for the draft, or the message that stops it. */
export const draftMcpBody = (
  draft: McpDraft,
  existing: McpServerListing | undefined,
): { ok: true; body: Record<string, unknown> } | { ok: false; error: McpMessage } => {
  const name = draft.name.trim();
  if (draft.transport === "remote") {
    const url = draft.url.trim();
    const parsedUrl = URL.parse(url);
    if (!name || !parsedUrl || !["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) return { ok: false, error: { key: "mcp.err.nameAndUrl" } };
    if (draft.type === "oauth") {
      return { ok: true, body: { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, url], env: {} } };
    }
    const parsed = parseMcpHeaders(draft.headers, existing && isRemoteMcpListing(existing) ? existing.headerKeys : []);
    if (!parsed.ok) return parsed;
    return { ok: true, body: { type: draft.type, url, headers: parsed.headers } };
  }
  const command = draft.command.trim();
  if (!name || !command) return { ok: false, error: { key: "mcp.err.nameAndCommand" } };
  const parsed = parseMcpEnvironment(draft.env, existing && !isRemoteMcpListing(existing) ? existing.envKeys : []);
  if (!parsed.ok) return parsed;
  return { ok: true, body: { command, args: parseMcpArguments(draft.args), env: parsed.env } };
};

/** `embedded` drops the Plugins window's scroller and padding for Settings. */
export function McpServersPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const { state: store } = useStore();
  // Servers marked Personal serve only the Private Bot (shared/personal-bot.ts).
  const personal = usePersonalConnections();
  // While enrolled with custom servers off, only approved servers can be added.
  const policy = store.config?.managedPolicy;
  const restricted = Boolean(policy && !policy.mcp.allowCustom);
  const [servers, setServers] = useState<McpServerListing[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<McpDraft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | McpMessage | null>(null);
  const [notice, setNotice] = useState<(McpMessage & { stateKey?: LocaleKey }) | null>(null);
  const [probe, setProbe] = useState<Record<string, ProbeResult>>({});
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [threat, setThreat] = useState<ThreatNotice | null>(null);
  const [secretStorage, setSecretStorage] = useState<McpSecretStorage | null>(null);
  /** The variable name typed for each server's moved command-line token. */
  const [argFix, setArgFix] = useState<Record<string, string>>({});
  const loadGeneration = useRef(0);

  /** A refused install shows its findings and a way to go ahead anyway;
   * anything else stays an ordinary error. */
  const failed = (cause: unknown, anyway: ThreatNotice["anyway"]) => {
    const scan = threatScanOf(cause);
    if (scan) setThreat({ scans: [scan], blocked: true, anyway });
    setError(cause instanceof Error ? cause.message : String(cause));
  };
  const noted = (result: { threatScan?: ThreatScanResult; threatScans?: Record<string, ThreatScanResult> }) => {
    const scans = threatNotes(result);
    setThreat(scans.length ? { scans, blocked: false } : null);
  };

  // Paste-to-add: the same block Claude Code, Cursor and Claude Desktop
  // write. The server applies the form's rules and adds them switched off.
  const importServers = async (overrideThreatScan = false) => {
    if (!importText.trim()) return;
    const generation = ++loadGeneration.current;
    setBusy("import");
    setError(null);
    setNotice(null);
    setThreat(null);
    try {
      const result = await api("/api/mcp/servers/import", {
        method: "POST",
        body: JSON.stringify({ json: importText, ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
      });
      updateMcpServers(result.servers ?? []);
      if (generation !== loadGeneration.current) return;
      setServers(result.servers ?? []);
      setNotice({ key: "mcp.imported", params: { names: (result.added ?? []).join(", ") } });
      noted(result);
      setImportText("");
      setImportOpen(false);
    } catch (cause) {
      if (generation === loadGeneration.current) failed(cause, { label: "threatScan.addAnyway", run: () => importServers(true) });
    } finally {
      if (generation === loadGeneration.current) setBusy(null);
    }
  };

  const load = useCallback(() => {
    const generation = ++loadGeneration.current;
    setBusy("load");
    setError(null);
    return api("/api/mcp/servers")
      .then((result) => {
        if (generation === loadGeneration.current) {
          setServers(result.servers ?? []);
          setSecretStorage(result.secretStorage ?? null);
          updateMcpServers(result.servers ?? []);
        }
      })
      .catch((cause) => {
        if (generation === loadGeneration.current) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (generation === loadGeneration.current) setBusy(null);
      });
  }, []);

  useEffect(() => {
    void load();
    return () => { loadGeneration.current += 1; };
  }, [load]);

  /** The quick fix: hand a moved command-line token to the server as the
   * environment variable it reads instead. */
  const fixArgument = async (server: McpServerListing, argument: string) => {
    const env = (argFix[server.name] ?? "").trim();
    if (!ENV_NAME.test(env)) {
      setError({ key: "mcp.env.invalidName", params: { key: env || "…" } });
      return;
    }
    const generation = ++loadGeneration.current;
    setBusy(`fix:${server.name}`);
    setError(null);
    try {
      const result = await api(`/api/mcp/servers/${encodeURIComponent(server.name)}/secure-argument`, {
        method: "POST",
        body: JSON.stringify({ argument, env }),
      });
      if (generation !== loadGeneration.current) return;
      setServers(result.servers ?? []);
      updateMcpServers(result.servers ?? []);
      setArgFix((current) => ({ ...current, [server.name]: "" }));
    } catch (cause) {
      if (generation === loadGeneration.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (generation === loadGeneration.current) setBusy(null);
    }
  };

  const closeEditor = () => {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
  };

  const save = async (overrideThreatScan = false) => {
    const name = draft.name.trim();
    const existing = editing === "new" ? undefined : servers?.find((server) => server.name === editing);
    const prepared = draftMcpBody(draft, existing);
    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }
    setBusy("save");
    loadGeneration.current += 1;
    setError(null);
    setNotice(null);
    setThreat(null);
    try {
      const result = await api(
        editing === "new" ? "/api/mcp/servers" : `/api/mcp/servers/${encodeURIComponent(name)}`,
        {
          method: editing === "new" ? "POST" : "PUT",
          body: JSON.stringify({
            ...(editing === "new" ? { name } : {}),
            ...prepared.body,
            ...(existing ? { enabled: existing.enabled } : {}),
            ...(overrideThreatScan ? { overrideThreatScan: true } : {}),
          }),
        },
      );
      setServers(result.servers ?? []);
      updateMcpServers(result.servers ?? []);
      setNotice({ key: editing === "new" ? "mcp.saved" : "mcp.updated", params: { name } });
      noted(result);
      closeEditor();
    } catch (cause) {
      failed(cause, { label: "threatScan.addAnyway", run: () => save(true) });
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (server: McpServerListing, overrideThreatScan = false) => {
    setBusy(`toggle:${server.name}`);
    loadGeneration.current += 1;
    setError(null);
    setThreat(null);
    try {
      const result = await api(`/api/mcp/servers/${server.name}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !server.enabled, ...(overrideThreatScan ? { overrideThreatScan: true } : {}) }),
      });
      setServers(result.servers ?? []);
      updateMcpServers(result.servers ?? []);
      setNotice({
        key: "mcp.toggled",
        params: { name: server.name },
        stateKey: server.enabled ? "mcp.state.off" : "mcp.state.on",
      });
      noted(result);
    } catch (cause) {
      failed(cause, { label: "threatScan.enableAnyway", run: () => toggle(server, true) });
    } finally {
      setBusy(null);
    }
  };

  const toggleReadOnly = async (server: McpServerListing) => {
    const next = server.autoAllowReadOnly === false;
    setBusy(`readonly:${server.name}`);
    loadGeneration.current += 1;
    setError(null);
    try {
      const result = await api(`/api/mcp/servers/${server.name}`, {
        method: "PATCH",
        body: JSON.stringify({ autoAllowReadOnly: next }),
      });
      setServers(result.servers ?? []);
      updateMcpServers(result.servers ?? []);
      setNotice({ key: next ? "mcp.readOnly.toggledOn" : "mcp.readOnly.toggledOff", params: { name: server.name } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const test = async (server: McpServerListing) => {
    setBusy(`test:${server.name}`);
    loadGeneration.current += 1;
    setError(null);
    setProbe((current) => {
      const next = { ...current };
      delete next[server.name];
      return next;
    });
    try {
      const result: ProbeResult = await api(`/api/mcp/servers/${server.name}/test`, { method: "POST" });
      setProbe((current) => ({ ...current, [server.name]: result }));
      // A working Test also clears a waiting sign-in on the server side.
      if (result.ok) setServers((current) => current?.map((listed) => listed.name === server.name ? { ...listed, auth: undefined } : listed) ?? current);
    } catch (cause) {
      setProbe((current) => ({
        ...current,
        [server.name]: { ok: false, error: cause instanceof Error ? cause.message : String(cause) },
      }));
    } finally {
      setBusy(null);
    }
  };

  /** The person's own click: the bridge may open the server's sign-in page,
   * and a success puts the server back on every bot's turns. */
  const reconnect = async (server: McpServerListing) => {
    setBusy(`reconnect:${server.name}`);
    loadGeneration.current += 1;
    setError(null);
    setProbe((current) => {
      const next = { ...current };
      delete next[server.name];
      return next;
    });
    try {
      const result: ProbeResult & { servers?: McpServerListing[] } = await api(`/api/mcp/servers/${server.name}/reconnect`, { method: "POST" });
      if (result.servers) setServers(result.servers);
      const { servers: _servers, ...probed } = result;
      setProbe((current) => ({ ...current, [server.name]: probed as ProbeResult }));
    } catch (cause) {
      setProbe((current) => ({
        ...current,
        [server.name]: { ok: false, error: cause instanceof Error ? cause.message : String(cause) },
      }));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (server: McpServerListing) => {
    if (!window.confirm(t("mcp.removeConfirm", { name: server.name }))) return;
    setBusy(`delete:${server.name}`);
    loadGeneration.current += 1;
    setError(null);
    try {
      const result = await api(`/api/mcp/servers/${server.name}`, { method: "DELETE" });
      setServers(result.servers ?? []);
      updateMcpServers(result.servers ?? []);
      setProbe((current) => {
        const next = { ...current };
        delete next[server.name];
        return next;
      });
      if (editing === server.name) closeEditor();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={embedded ? "min-w-0" : "min-h-0 flex-1 overflow-y-auto px-6 pb-7 pt-5 sm:px-8"}>
      <div className="mx-auto max-w-[840px]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">{t("mcp.title")}</h3>
            <p className="mt-1 max-w-[610px] text-[12.5px] leading-relaxed text-ink-secondary">
              {t("mcp.subtitle")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              disabled={busy !== null}
              className="rounded-lg p-2 text-ink-secondary transition-colors hover:bg-raised hover:text-ink disabled:opacity-40"
              aria-label={t("mcp.refreshAria")}
            >
              <RefreshCw size={16} className={cn(busy === "load" && "animate-spin")} />
            </button>
            <button
              type="button"
              disabled={busy !== null || restricted}
              title={restricted && policy ? t("policy.managedBy", { organization: policy.organizationName }) : undefined}
              onClick={() => {
                setImportOpen((open) => !open);
                setError(null);
                setNotice(null);
              }}
              className="flex items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[12.5px] font-medium text-ink hover:bg-raised-hover disabled:opacity-40"
            >
              <ClipboardPaste size={14} /> {t("mcp.import")}
            </button>
            <button
              type="button"
              disabled={busy !== null || (restricted && !policy?.mcp.allowlist.length)}
              title={restricted && policy ? t("policy.managedBy", { organization: policy.organizationName }) : undefined}
              onClick={() => {
                setEditing("new");
                setDraft(EMPTY_DRAFT);
                setError(null);
                setNotice(null);
              }}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-[12.5px] font-medium text-white disabled:opacity-40"
            >
              <Plus size={14} /> {t("mcp.addServer")}
            </button>
          </div>
        </div>

        {restricted && policy && <p role="status" className="mt-3 text-[12.5px] leading-relaxed text-ink-secondary">{t("policy.mcpRestricted", { organization: policy.organizationName })}</p>}
        <ClaudeMcpSwitch />
        <McpImportDetected
          disabled={restricted}
          onImported={(result) => {
            const next = (result.servers ?? []) as McpServerListing[];
            loadGeneration.current += 1;
            setServers(next);
            updateMcpServers(next);
            setError(null);
            setNotice({ key: "mcp.imported", params: { names: (result.added ?? []).join(", ") } });
            noted(result as { threatScans?: Record<string, ThreatScanResult> });
          }}
        />

        {importOpen && (
          <div className="mt-4 rounded-2xl border border-hairline/60 bg-card p-4 sm:p-5">
            <div className="text-[14px] font-medium text-ink">{t("mcp.import")}</div>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("mcp.importHint")}</p>
            <textarea
              autoFocus
              aria-label={t("mcp.import")}
              value={importText}
              onChange={(event) => setImportText(event.target.value)}
              spellCheck={false}
              rows={8}
              placeholder={'{\n  "mcpServers": {\n    "notes": { "command": "npx", "args": ["-y", "@example/notes-mcp"], "env": { "NOTES_TOKEN": "…" } },\n    "docs": { "type": "http", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer …" } }\n  }\n}'}
              className="mt-3 w-full resize-y rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 font-mono text-[12px] leading-relaxed text-ink outline-none focus:border-accent"
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy === "import"}
                onClick={() => {
                  setImportOpen(false);
                  setImportText("");
                }}
                className="rounded-lg px-3 py-2 text-[12.5px] text-ink-secondary hover:text-ink"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={busy !== null || !importText.trim()}
                onClick={() => void importServers()}
                className="rounded-lg bg-accent px-3 py-2 text-[12.5px] font-medium text-accent-ink disabled:opacity-40"
              >
                {t("mcp.importAction")}
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 rounded-xl border border-hairline/50 bg-raised/35 px-4 py-3 text-[12px] leading-relaxed text-ink-secondary">
          {t("mcp.trustNotice")}
        </div>

        {error && <div role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">{typeof error === "string" ? error : t(error.key, error.params)}</div>}
        {threat && (
          <div data-threat-notice>
            {threat.scans.map((scan) => <ThreatScanVerdict key={scan.target} result={scan} />)}
            {threat.blocked && threat.anyway && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void threat.anyway!.run()}
                className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
              >
                {t(threat.anyway.label)}
              </button>
            )}
          </div>
        )}
        {notice && <div role="status" className="mt-3 rounded-lg bg-success/10 px-3 py-2 text-[12px] text-success">{t(notice.key, {
          ...notice.params,
          ...(notice.stateKey ? { state: t(notice.stateKey) } : {}),
        })}</div>}

        {editing && (
          <div className="mt-4 rounded-2xl border border-hairline/60 bg-card p-4 sm:p-5">
            <div className="text-[14px] font-medium text-ink">{editing === "new" ? t("mcp.editorNew") : t("mcp.editorEdit", { name: editing })}</div>
            {editing === "new" && (
              <div className="mt-3 inline-flex rounded-lg bg-raised p-0.5" role="radiogroup" aria-label={t("mcp.field.type")}>
                {(["remote", "stdio"] as const).map((transport) => (
                  <button
                    key={transport}
                    type="button"
                    role="radio"
                    aria-checked={draft.transport === transport}
                    onClick={() => setDraft((current) => ({ ...current, transport }))}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors",
                      draft.transport === transport ? "bg-card text-ink shadow-sm" : "text-ink-secondary hover:text-ink",
                    )}
                  >
                    {t(transport === "stdio" ? "mcp.transport.stdio" : "mcp.transport.remote")}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.name")}</span>
                <input
                  autoFocus={editing === "new"}
                  disabled={editing !== "new"}
                  value={draft.name}
                  maxLength={32}
                  onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value.toLowerCase() }))}
                  placeholder="github"
                  className="mt-1.5 w-full rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 text-[13px] text-ink outline-none focus:border-accent disabled:opacity-60"
                />
              </label>
              {draft.transport === "remote" ? (
                <>
                  <label className="block">
                    <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.url")}</span>
                    <input
                      autoFocus={editing !== "new"}
                      value={draft.url}
                      onChange={(event) => setDraft((current) => ({ ...current, url: event.target.value }))}
                      placeholder="https://mcp.example.com/mcp"
                      className="mt-1.5 w-full rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 text-[13px] text-ink outline-none focus:border-accent"
                    />
                  </label>
                  <McpRemoteOptions draft={draft} onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))} />
                </>
              ) : (
                <>
              <label className="block">
                <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.command")}</span>
                <input
                  autoFocus={editing !== "new"}
                  value={draft.command}
                  onChange={(event) => setDraft((current) => ({ ...current, command: event.target.value }))}
                  placeholder="npx"
                  className="mt-1.5 w-full rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block">
                <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.args")}</span>
                <textarea
                  value={draft.args}
                  onChange={(event) => setDraft((current) => ({ ...current, args: event.target.value }))}
                  placeholder={"-y\n@modelcontextprotocol/server-github"}
                  rows={5}
                  className="mt-1.5 w-full resize-y rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block">
                <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.env")}</span>
                <textarea
                  value={draft.env}
                  onChange={(event) => setDraft((current) => ({ ...current, env: event.target.value }))}
                  placeholder="GITHUB_TOKEN=…"
                  rows={5}
                  className="mt-1.5 w-full resize-y rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
                />
                {editing !== "new" && <span className="mt-1.5 block text-[11px] text-ink-secondary">{t("mcp.envHint")}</span>}
              </label>
                </>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeEditor} className="rounded-lg px-3 py-2 text-[12.5px] text-ink-secondary hover:bg-raised">{t("mcp.cancel")}</button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void save()}
                className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[12.5px] font-medium text-white disabled:opacity-50"
              >
                {busy === "save" && <Loader2 size={13} className="animate-spin" />} {t("mcp.save")}
              </button>
            </div>
          </div>
        )}

        {servers === null ? (
          <div className="flex items-center justify-center gap-2 py-24 text-[13px] text-ink-secondary"><Loader2 size={14} className="animate-spin" /> {t("mcp.loading")}</div>
        ) : servers.length === 0 && !editing ? (
          <div className="mt-5 flex min-h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-hairline/60 text-center">
            <div className="flex size-11 items-center justify-center rounded-xl bg-raised text-ink-secondary"><ServerCog size={21} /></div>
            <div className="mt-3 text-[14px] font-medium text-ink">{t("mcp.empty.title")}</div>
            <div className="mt-1 max-w-sm text-[12.5px] text-ink-secondary">{t("mcp.empty.desc")}</div>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            {secretStorage && secretStorage !== "os" && servers.some((server) => (isRemoteMcpListing(server) ? server.headerKeys : server.envKeys).length > 0) && (
              <div role="status" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-warning" data-mcp-secret-storage={secretStorage}>
                {t(secretStorage === "unavailable" ? "mcp.secure.unavailable" : secretStorage === "insecure" ? "mcp.secure.insecure" : "mcp.secure.plaintext")}
              </div>
            )}
            {servers.map((server) => {
              const result = probe[server.name];
              return (
                <div key={server.name} className="rounded-2xl border border-hairline/50 bg-card px-4 py-4 sm:px-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", server.enabled ? "bg-success/10 text-success" : "bg-raised text-ink-secondary")}>
                      {isRemoteMcpListing(server) ? <Globe size={19} /> : <ServerCog size={19} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14px] font-medium text-ink">{server.name}</span>
                        <span className={cn("rounded-full px-2 py-0.5 text-[10.5px]", server.enabled ? "bg-success/10 text-success" : "bg-raised text-ink-secondary")}>{t(server.enabled ? "mcp.badge.on" : "mcp.badge.off")}</span>
                        {server.managedBy && <span className="rounded-full bg-raised px-2 py-0.5 text-[10.5px] text-ink-secondary">{t("policy.managedBy", { organization: server.managedBy })}</span>}
                        {server.auth ? <span className="rounded-full bg-warning/10 px-2 py-0.5 text-[10.5px] text-warning" data-mcp-needs-reconnect>{t("mcp.auth.badge")}</span> : server.chibitekSignIn && <span className="truncate rounded-full bg-success/10 px-2 py-0.5 text-[10.5px] text-success" data-mcp-chibitek-signin>{t("mcp.chibitek.badge", { name: server.chibitekSignIn.name })}</span>}
                        {!server.managedBy && (
                          <label className="ml-auto flex shrink-0 items-center gap-1.5 text-[11.5px] text-ink-secondary" title={t("owner.connectionHint")}>
                            <span>{t("owner.personal")}</span>
                            <Switch checked={personal.connections.mcpServers.includes(server.name)} disabled={busy !== null}
                              aria-label={t("owner.connectionToggle", { name: server.name })}
                              onClick={() => void personal.set("mcpServers", server.name, !personal.connections.mcpServers.includes(server.name))
                                .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))} />
                          </label>
                        )}
                      </div>
                      {server.managedBy && <div className="mt-1 text-[11.5px] text-ink-secondary">{t("policy.mcpBlocked", { organization: server.managedBy })}</div>}
                      {server.auth && (() => {
                        const message = mcpAuthMessage(server.auth);
                        return <div role="status" className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary" data-mcp-auth>{t(message.key, message.params)}</div>;
                      })()}
                      {server.unavailable && <div role="status" className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary" data-mcp-unavailable>{server.unavailable}</div>}
                      <div className="mt-1 truncate font-mono text-[11.5px] text-ink-secondary">{isRemoteMcpListing(server) ? server.url : [server.command, ...server.args].join(" ")}</div>
                      {isRemoteMcpListing(server)
                        ? server.headerKeys.length > 0 && <div className="mt-1 truncate text-[11px] text-ink-secondary">{t("mcp.headersSaved", { keys: server.headerKeys.join(", ") })}</div>
                        : server.envKeys.length > 0 && <div className="mt-1 truncate text-[11px] text-ink-secondary">{t("mcp.secretsSaved", { keys: server.envKeys.join(", ") })}</div>}
                      {server.secureKeys && server.secureKeys.length > 0 && (
                        <div className="mt-1 truncate text-[11px] text-success" data-mcp-secure-keys>{t("mcp.secure.stored", { keys: server.secureKeys.join(", ") })}</div>
                      )}
                      {server.needsFix === "missing-secret" && (
                        <div role="status" className="mt-1 text-[11.5px] leading-relaxed text-warning" data-mcp-needs-fix="missing-secret">{t("mcp.secure.missing")}</div>
                      )}
                      {server.needsFix === "token-argument" && server.parkedArgs?.[0] && (
                        <div className="mt-2 rounded-lg bg-warning/10 px-3 py-2.5" data-mcp-needs-fix="token-argument">
                          <div className="text-[11.5px] leading-relaxed text-warning">{t("mcp.secure.argFix", { argument: `#${server.parkedArgs[0]}` })}</div>
                          <div className="mt-2 flex gap-2">
                            <input
                              value={argFix[server.name] ?? ""}
                              onChange={(event) => setArgFix((current) => ({ ...current, [server.name]: event.target.value }))}
                              placeholder="API_KEY"
                              aria-label={t("mcp.secure.argFixAria", { name: server.name })}
                              className="min-w-0 flex-1 rounded-lg border border-hairline/60 bg-raised px-2.5 py-1.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
                            />
                            <button type="button" disabled={busy !== null} onClick={() => void fixArgument(server, server.parkedArgs![0]!)} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-50">
                              {busy === `fix:${server.name}` && <Loader2 size={13} className="animate-spin" />} {t("mcp.secure.argFixButton")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {server.auth && (
                        <button type="button" disabled={busy !== null} onClick={() => void reconnect(server)} className="flex items-center gap-1.5 rounded-lg bg-warning/10 px-2.5 py-2 text-[12px] text-warning hover:bg-warning/15 disabled:opacity-40" aria-label={t("mcp.reconnectAria", { name: server.name })} title={t("mcp.reconnectHint")}>
                          {busy === `reconnect:${server.name}` ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />} {t("mcp.reconnect")}
                        </button>
                      )}
                      <button type="button" disabled={busy !== null} onClick={() => void test(server)} className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px] text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-40">
                        {busy === `test:${server.name}` ? <Loader2 size={14} className="animate-spin" /> : <FlaskConical size={14} />} {t("mcp.test")}
                      </button>
                      <button type="button" disabled={busy !== null} onClick={() => void toggle(server)} className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px] text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-40" aria-label={t("mcp.toggleAria", {
                        name: server.name,
                        state: t(server.enabled ? "mcp.state.off" : "mcp.state.on"),
                      })}>
                        {busy === `toggle:${server.name}` ? <Loader2 size={14} className="animate-spin" /> : <CirclePower size={14} />} {t(server.enabled ? "mcp.turnOff" : "mcp.turnOn")}
                      </button>
                      <button type="button" disabled={busy !== null} onClick={() => { setEditing(server.name); setDraft(draftFor(server)); setError(null); setNotice(null); }} className="rounded-lg p-2 text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-40" aria-label={t("mcp.editAria", { name: server.name })}><Pencil size={14} /></button>
                      <button type="button" disabled={busy !== null} onClick={() => void remove(server)} className="rounded-lg p-2 text-ink-secondary hover:bg-danger/10 hover:text-danger disabled:opacity-40" aria-label={t("mcp.removeAria", { name: server.name })}><Trash2 size={14} /></button>
                    </div>
                  </div>
                  <div className="mt-3 flex items-start justify-between gap-4 border-t border-hairline/30 pt-3">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-ink">{t("mcp.readOnly.title")}</div>
                      <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-secondary">{t("mcp.readOnly.desc")}</p>
                    </div>
                    <Switch
                      checked={server.autoAllowReadOnly !== false}
                      aria-label={t("mcp.readOnly.aria", { name: server.name })}
                      disabled={busy !== null}
                      onClick={() => void toggleReadOnly(server)}
                      className="mt-0.5 shrink-0 disabled:cursor-wait disabled:opacity-50"
                    />
                  </div>
                  {result && (
                    <div role="status" className={cn("mt-3 rounded-lg px-3 py-2 text-[12px]", result.ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger")}>
                      {result.ok ? (
                        <span className="flex items-start gap-2"><CheckCircle2 size={14} className="mt-px shrink-0" /> <span>{t("mcp.probe.connected")} {probeToolsLabel(result.tools)}{server.autoAllowReadOnly !== false && readOnlyProbeTools(result.tools).length > 0 && (
                          <span className="block text-ink-secondary">{t("mcp.probe.readOnly", { names: readOnlyProbeTools(result.tools).join(", ") })}</span>
                        )}</span></span>
                      ) : result.error}
                    </div>
                  )}
                  {result?.threatScan && <ThreatScanVerdict result={result.threatScan} />}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** The one Claude-only setting on this page, in the words a person would
 * use. Claude bots normally see just the servers listed here; this switch
 * also gives them the MCP servers and connectors of this machine's own
 * Claude Code setup — what Codex bots already do with their config. Saved
 * on the workspace; the next message picks it up. */
export function ClaudeMcpSwitch() {
  const { state, dispatch } = useStore();
  const enabled = claudeUserMcpEnabled(state.config);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ features: { claudeUserMcp: !enabled } }),
      });
      dispatch({ type: "configStatus", config });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 flex items-start justify-between gap-4 rounded-2xl border border-hairline/50 bg-card px-4 py-4 sm:px-5">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink">{t("mcp.claude.title")}</div>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("mcp.claude.desc")}</p>
        {failed && <p role="alert" className="mt-1 text-[12px] text-danger">{t("mcp.claude.error")}</p>}
      </div>
      <Switch
        checked={enabled}
        aria-label={t("mcp.claude.aria")}
        disabled={saving}
        onClick={() => void toggle()}
        className="mt-0.5 shrink-0 disabled:cursor-wait disabled:opacity-50"
      />
    </div>
  );
}
