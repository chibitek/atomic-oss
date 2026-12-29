// Settings → AI & accounts → Local models:
//   GET    /api/local-models              Ollama's installed models, other local servers' models, this machine's memory
//   POST   /api/local-models/pull         { name } → NDJSON progress lines, then { done: true } or { error }
//   DELETE /api/local-models?name=<tag>   remove one model from Ollama
//   PUT    /api/local-models/settings     { runsOtherServices } → { runsOtherServices }
// Admin scope (not in CLIENT_ALLOW), refused to a bot's capability token and
// on a hosted-models server. The server talks to Ollama so the page never
// reaches 127.0.0.1:11434 itself. Closing the pull request cancels the pull.
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { isOllamaCloudModel, validLocalModelTag } from "../../shared/local-models.ts";
import { ollamaBinaryHere } from "../app-installers.ts";
import { localModelSettings, type LocalModelSettings } from "../local-model-settings.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const OLLAMA_LOCAL_URL = "http://127.0.0.1:11434";
export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

export interface LocalModelBot {
  id: string;
  name: string;
  modelSelection: { instanceId: string; model: string };
}

export interface LocalModelEngine {
  instanceId: string;
  displayName: string;
  /** The instance's endpoint and model, when its config sets them. */
  url?: string;
  model?: string;
}

export interface LocalServerModels {
  label: string;
  models: string[];
}

export interface LocalModelRouteDeps {
  ollamaUrl?: string;
  fetchImpl?: typeof fetch;
  totalMemory: () => number;
  ollamaInstalled: () => boolean;
  /** Models served by the other local servers Atomic already probes (LM Studio, oMLX, …). */
  otherServers: () => Promise<LocalServerModels[]>;
  bots: () => readonly LocalModelBot[];
  engines: () => readonly LocalModelEngine[];
  disabled: () => boolean;
  /** "This computer also runs other services": local models may use 50% of memory, not 60%. */
  settings?: Pick<LocalModelSettings, "runsOtherServices" | "setRunsOtherServices">;
  fromBot?: (req: IncomingMessage) => boolean;
}

export interface LocalModelUse {
  kind: "bot" | "engine";
  id: string;
  name: string;
}

export interface InstalledLocalModel {
  name: string;
  sizeBytes: number;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  modifiedAt?: string;
  cloud: boolean;
  usedBy: LocalModelUse[];
}

type OllamaStatus = "running" | "stopped" | "missing";

const PROBE_TIMEOUT_MS = 2_000;

/** `qwen3` and `qwen3:latest` are one model to Ollama. */
function sameModel(a: string, b: string): boolean {
  const bare = (value: string) => value.replace(/:latest$/, "");
  return bare(a) === bare(b);
}

function isLocalOllamaUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname) && (parsed.port || "80") === "11434";
  } catch {
    return false;
  }
}

/** Which bots and engines run this Ollama model: a bot picked it from an
 * engine's Custom list (`ollama::name`), or an engine points at local
 * Ollama with it as its model. */
export function localModelUsage(name: string, bots: readonly LocalModelBot[], engines: readonly LocalModelEngine[]): LocalModelUse[] {
  const localEngines = new Map(engines.filter((engine) => isLocalOllamaUrl(engine.url)).map((engine) => [engine.instanceId, engine]));
  const out: LocalModelUse[] = [];
  for (const engine of localEngines.values()) {
    if (engine.model && sameModel(engine.model, name)) out.push({ kind: "engine", id: engine.instanceId, name: engine.displayName });
  }
  for (const bot of bots) {
    const { instanceId, model } = bot.modelSelection;
    const sep = model.indexOf("::");
    const injected = sep > 0 && ["ollama", "local_ollama"].includes(model.slice(0, sep)) && sameModel(model.slice(sep + 2), name);
    const direct = localEngines.has(instanceId) && sameModel(model, name);
    if (injected || direct) out.push({ kind: "bot", id: bot.id, name: bot.name });
  }
  return out;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export function installedModelsFromTags(payload: unknown, bots: readonly LocalModelBot[], engines: readonly LocalModelEngine[]): InstalledLocalModel[] {
  const rows = payload && typeof payload === "object" && Array.isArray((payload as { models?: unknown }).models)
    ? (payload as { models: unknown[] }).models : [];
  const out: InstalledLocalModel[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const name = text(record.name) ?? text(record.model);
    if (!name) continue;
    const details = record.details && typeof record.details === "object" ? record.details as Record<string, unknown> : {};
    out.push({
      name,
      sizeBytes: typeof record.size === "number" && Number.isFinite(record.size) ? record.size : 0,
      ...(text(details.family) ? { family: text(details.family) } : {}),
      ...(text(details.parameter_size) ? { parameterSize: text(details.parameter_size) } : {}),
      ...(text(details.quantization_level) ? { quantization: text(details.quantization_level) } : {}),
      ...(text(record.modified_at) ? { modifiedAt: text(record.modified_at) } : {}),
      cloud: isOllamaCloudModel({ ...record, name }),
      usedBy: localModelUsage(name, bots, engines),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The Ollama app, Atomic's own install of it, or the `ollama` command on PATH. */
export function ollamaInstalledHere(env: NodeJS.ProcessEnv = process.env): boolean {
  const apps = process.platform === "darwin" ? ["/Applications/Ollama.app", join(homedir(), "Applications", "Ollama.app")] : [ollamaBinaryHere()].filter((path): path is string => Boolean(path));
  if (apps.some((path) => existsSync(path))) return true;
  const names = process.platform === "win32" ? ["ollama.exe"] : ["ollama"];
  return (env.PATH ?? "").split(delimiter).filter(Boolean).some((dir) => names.some((name) => existsSync(join(dir, name))));
}

async function readError(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch { /* not JSON */ }
  return body.trim().slice(0, 300) || `Ollama answered ${response.status}.`;
}

export function createLocalModelRoutes(deps: LocalModelRouteDeps): RouteHandler {
  const base = (deps.ollamaUrl ?? OLLAMA_LOCAL_URL).replace(/\/$/, "");
  const fetchImpl = deps.fetchImpl ?? fetch;
  const settings = deps.settings ?? localModelSettings;

  const status = async (): Promise<{ state: OllamaStatus; version?: string }> => {
    try {
      const response = await fetchImpl(`${base}/api/version`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      if (!response.ok) return { state: "stopped" };
      const body = await response.json().catch(() => ({})) as { version?: unknown };
      return { state: "running", ...(text(body.version) ? { version: text(body.version) } : {}) };
    } catch {
      return { state: deps.ollamaInstalled() ? "stopped" : "missing" };
    }
  };

  const notRunning = (state: OllamaStatus) => state === "missing"
    ? { error: "Ollama is not installed on this computer.", ollama: state, downloadUrl: OLLAMA_DOWNLOAD_URL }
    : { error: "Ollama is not running. Open the Ollama app, then try again.", ollama: state };

  return async ({ req, res, url, path, method, json, readBody }) => {
    if (path !== "/api/local-models" && path !== "/api/local-models/pull" && path !== "/api/local-models/settings") return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot manage local models." });
    if (deps.disabled()) return json(res, 403, { error: "Local models are managed by this server's administrator." });

    if (path === "/api/local-models" && method === "GET") {
      const [ollama, others] = await Promise.all([status(), deps.otherServers().catch(() => [])]);
      let models: InstalledLocalModel[] = [];
      let error: string | undefined;
      if (ollama.state === "running") {
        try {
          const response = await fetchImpl(`${base}/api/tags`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
          if (response.ok) models = installedModelsFromTags(await response.json(), deps.bots(), deps.engines());
          else error = await readError(response);
        } catch {
          error = "Ollama did not answer with its model list.";
        }
      }
      return json(res, 200, {
        ollama: { ...ollama, models, ...(error ? { error } : {}), downloadUrl: OLLAMA_DOWNLOAD_URL },
        others: others.filter((server) => server.models.length > 0),
        memoryBytes: deps.totalMemory(),
        runsOtherServices: settings.runsOtherServices,
      });
    }

    if (path === "/api/local-models/settings") {
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req, 1_024);
      const value = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).runsOtherServices : undefined;
      if (typeof value !== "boolean") return json(res, 400, { error: "runsOtherServices must be true or false" });
      settings.setRunsOtherServices(value);
      return json(res, 200, { runsOtherServices: value });
    }

    if (path === "/api/local-models" && method === "DELETE") {
      const name = url.searchParams.get("name") ?? "";
      if (!validLocalModelTag(name)) return json(res, 400, { error: "Choose a model to remove." });
      const ollama = await status();
      if (ollama.state !== "running") return json(res, 503, notRunning(ollama.state));
      const users = localModelUsage(name, deps.bots(), deps.engines());
      if (users.length) return json(res, 409, { error: `${users.map((use) => use.name).join(", ")} still use this model. Choose another model for them first.`, usedBy: users });
      const response = await fetchImpl(`${base}/api/delete`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: name, name }),
      }).catch(() => null);
      if (!response) return json(res, 503, notRunning("stopped"));
      if (response.status === 404) return json(res, 404, { error: "Ollama does not have that model." });
      if (!response.ok) return json(res, 502, { error: await readError(response) });
      return json(res, 200, { ok: true });
    }

    if (path === "/api/local-models/pull" && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const body = await readBody(req, 4_096);
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!validLocalModelTag(name)) return json(res, 400, { error: "Enter a model name like qwen3:8b." });
      const ollama = await status();
      if (ollama.state !== "running") return json(res, 503, notRunning(ollama.state));

      const upstream = new AbortController();
      res.on("close", () => { if (!res.writableFinished) upstream.abort(); });
      let response: Response;
      try {
        response = await fetchImpl(`${base}/api/pull`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: name, name, stream: true }),
          signal: upstream.signal,
        });
      } catch {
        if (upstream.signal.aborted) return;
        return json(res, 503, notRunning("stopped"));
      }
      if (!response.ok || !response.body) return json(res, 502, { error: await readError(response) });

      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
      const layers = new Map<string, { total: number; completed: number }>();
      const send = (line: object) => { if (!res.writableEnded) res.write(`${JSON.stringify(line)}\n`); };
      let finished = false;
      const handle = (raw: string) => {
        if (!raw.trim() || finished) return;
        let event: Record<string, unknown>;
        try { event = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
        if (typeof event.error === "string") {
          finished = true;
          send({ error: event.error });
          return;
        }
        const digest = text(event.digest);
        if (digest && typeof event.total === "number") {
          layers.set(digest, { total: event.total, completed: typeof event.completed === "number" ? event.completed : 0 });
        }
        let total = 0;
        let completed = 0;
        for (const layer of layers.values()) { total += layer.total; completed += Math.min(layer.completed, layer.total); }
        const statusText = text(event.status) ?? "";
        send({ status: statusText, ...(total ? { total, completed } : {}) });
        if (statusText === "success") {
          finished = true;
          send({ done: true });
        }
      };
      const decoder = new TextDecoder();
      let buffered = "";
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffered += decoder.decode(chunk, { stream: true });
          let newline = buffered.indexOf("\n");
          while (newline >= 0) {
            handle(buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
            newline = buffered.indexOf("\n");
          }
        }
        handle(buffered + decoder.decode());
        if (!finished) send({ error: "The download stopped before it finished." });
      } catch {
        if (!upstream.signal.aborted) send({ error: "Ollama stopped answering during the download." });
      }
      res.end();
      return;
    }

    return json(res, 405, { error: "method not allowed" });
  };
}
