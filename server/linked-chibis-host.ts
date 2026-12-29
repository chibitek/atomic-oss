// Linked Chibis wired into the harness (server/linked-chibis.ts holds the
// protocol). Kept out of server/index.ts on purpose: that file only builds
// this host with its own store and turn dispatcher, hands it three kinds of
// request, and starts and stops it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";

import { json, readBody } from "./harness/http.ts";
import {
  appendMeshAudit, DEFAULT_WORKER_SCOPE, HANDOFF_TIMEOUT_MS, handoffResultSchema, handoffView, LinkedChibis,
  OrchestratorLinkStore, runWorkerLoop, sendHandoffSchema, workerHelloSchema, type ControlAttempt, type MeshAuditEntry,
} from "./linked-chibis.ts";
import { pairDesktopCompanion } from "../electron/desktop-companion-client.mjs";

export { noCoordinationPrompt } from "./coordination-fallback.ts";

interface ChibiLike { id: string; name: string; threadId: string; avatarUrl?: string; modelSelection?: { instanceId: string; model: string } }
interface TaskLike { title?: string; threadId: string; archivedAt?: number }
interface MessageLike { role: string; kind: string; at: number; text?: string }

/** What the host borrows from server/index.ts. */
export interface MeshHostDeps {
  dataDir: string;
  store: {
    builtinChibi(): ChibiLike | undefined;
    tasks(botId: string): TaskLike[];
    createTask(botId: string, title: string, activate: boolean, projectId: undefined, openedBy: { botId: string; name: string; at: number }): TaskLike | null;
    messagesFor(threadId: string): MessageLike[];
    projectBotForTask(botId: string, threadId: string): { modelSelection?: { instanceId: string; model: string } } | null;
    appendMessage(threadId: string, message: { role: "bot"; kind: "text"; text: string }): unknown;
    patchTask(botId: string, threadId: string, patch: { unread: boolean }): unknown;
  };
  startTurn(botId: string, text: string, opts: { threadId: string; unattended: true; commsDepth: number; onTurnSettled: () => void; onDispatchError: (message: string) => void }): Promise<unknown>;
  threadBusy(botId: string, threadId: string): boolean;
  /** The one-hop cap (server/index.ts MAX_COMMS_DEPTH). */
  maxDepth: () => number;
  engineName(instanceId: string): string | undefined;
  /** One notification to this desktop's owner about Chibi's main conversation. */
  notifyOwner(chibi: ChibiLike, headline: string): void;
}

type Auth = { kind: string };
const hostName = () => hostname().slice(0, 120);

export function createMeshHost(deps: MeshHostDeps) {
  const linked = new LinkedChibis();
  const link = new OrchestratorLinkStore(deps.dataDir);
  let state: { connected: boolean; error?: string; lastTaskAt?: number } = { connected: false };
  let abort: AbortController | null = null;
  const audit = (entry: MeshAuditEntry) => { void appendMeshAudit(deps.dataDir, entry).catch(() => {}); };
  const modelLabel = (selection?: { instanceId: string; model: string }) =>
    selection ? `${deps.engineName(selection.instanceId) ?? selection.instanceId} ${selection.model}`.trim().slice(0, 120) : undefined;

  /** Run one task on this desktop's Chibi: unattended, at the one-hop cap
   * (it does the work itself and starts no onward handoff), on its own
   * engine and approval levels, in one thread per orchestrator. */
  async function runTask(orchestratorName: string, prompt: string): Promise<{ text: string; model?: string }> {
    const chibi = deps.store.builtinChibi();
    if (!chibi) throw new Error("Chibi is missing on this desktop");
    const title = `Tasks from ${orchestratorName}`.slice(0, 80);
    const task = deps.store.tasks(chibi.id).find((candidate) => candidate.title === title && !candidate.archivedAt)
      ?? deps.store.createTask(chibi.id, title, false, undefined, { botId: chibi.id, name: chibi.name, at: Date.now() });
    if (!task) throw new Error("Could not open the linked tasks conversation");
    if (deps.threadBusy(chibi.id, task.threadId)) throw new Error("Chibi on this desktop is still working on the previous linked task");
    const startedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out on this desktop")), HANDOFF_TIMEOUT_MS - 60_000);
      timer.unref?.();
      deps.startTurn(chibi.id, prompt, {
        threadId: task.threadId, unattended: true, commsDepth: deps.maxDepth(),
        onTurnSettled: () => { clearTimeout(timer); resolve(); },
        onDispatchError: (message) => { clearTimeout(timer); reject(new Error(message)); },
      }).catch((error) => { clearTimeout(timer); reject(error); });
    });
    const text = deps.store.messagesFor(task.threadId).filter((message) => message.role === "bot" && message.kind === "text" && message.at >= startedAt && message.text)
      .at(-1)?.text ?? "";
    const model = modelLabel(deps.store.projectBotForTask(chibi.id, task.threadId)?.modelSelection);
    return { text, ...(model ? { model } : {}) };
  }

  /** A refused task reaches this desktop's owner in Chibi's main
   * conversation, with the exact wording that was refused. */
  function reportRefusal(orchestratorName: string, attempts: ControlAttempt[]): void {
    const chibi = deps.store.builtinChibi();
    if (!chibi) return;
    const text = [`I refused a task from the Chibi on ${orchestratorName}. Nothing ran.`,
      ...attempts.map((attempt) => `- It ${attempt.reason}: "${attempt.excerpt}"`),
      "If you did not expect this, turn off Take tasks in Settings > Remote access."].join("\n");
    deps.store.appendMessage(chibi.threadId, { role: "bot", kind: "text", text });
    deps.store.patchTask(chibi.id, chibi.threadId, { unread: true });
    deps.notifyOwner(chibi, `Refused a task from ${orchestratorName}`);
  }

  function start(): void {
    abort?.abort();
    abort = null;
    if (!link.read()) { state = { connected: false }; return; }
    const mine = new AbortController();
    abort = mine;
    const platform = process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux";
    void runWorkerLoop({
      link: () => link.read(),
      hello: () => {
        const chibi = deps.store.builtinChibi();
        const model = modelLabel(chibi?.modelSelection);
        return { name: hostName(), platform, chibiName: (chibi?.name ?? "Chibi").slice(0, 60), models: model ? [model] : [], scope: link.read()?.scope ?? DEFAULT_WORKER_SCOPE };
      },
      fetch: (url, init) => fetch(url, init),
      run: ({ prompt }) => runTask(link.read()?.orchestratorName ?? "a linked desktop", prompt),
      reportRefusal: ({ orchestratorName, attempts }) => reportRefusal(orchestratorName, attempts),
      audit,
      machine: hostName(),
      chibiName: deps.store.builtinChibi()?.name ?? "Chibi",
      sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("stopped")); }, { once: true });
      }),
      status: (next) => { if (abort === mine) state = { ...state, ...next, ...(next.connected ? { error: undefined } : {}) }; },
    }, mine.signal).catch(() => {});
  }

  const failure = (res: ServerResponse, error: unknown) =>
    json(res, (error as { status?: number }).status ?? 409, { error: error instanceof Error ? error.message : String(error) });

  /** The orchestrator's companion routes and the worker owner's link routes.
   * Returns false for any other path. */
  async function route(req: IncomingMessage, res: ServerResponse, path: string, method: string, auth: Auth): Promise<boolean> {
    const worker = /^\/api\/mesh\/worker\/(hello|next|result)$/.exec(path);
    if (worker) {
      // Bound to the device id the companion verified from the bearer.
      const raw = req.headers["x-openmausbot-companion-device"];
      const deviceId = Array.isArray(raw) ? "" : String(raw ?? "");
      if (req.headers["x-openmausbot-companion"] !== "1" || !/^[\w-]{1,128}$/.test(deviceId)) {
        json(res, 403, { error: "Link this desktop through Remote access pairing first" });
        return true;
      }
      try {
        if (worker[1] === "hello" && method === "POST") {
          const parsed = workerHelloSchema.safeParse(await readBody(req, 16_384));
          if (!parsed.success) json(res, 400, { error: "Invalid hello" });
          else { linked.hello(deviceId, parsed.data.name, parsed.data); json(res, 200, { ok: true, orchestrator: hostName() }); }
        } else if (worker[1] === "next" && method === "GET") {
          json(res, 200, { task: await linked.next(deviceId) });
        } else if (worker[1] === "result" && method === "POST") {
          const parsed = handoffResultSchema.safeParse(await readBody(req, 64_000));
          if (!parsed.success) json(res, 400, { error: "Invalid result" });
          else {
            const handoff = linked.complete(deviceId, parsed.data);
            audit({ at: Date.now(), side: "orchestrator", event: "finished", handoffId: handoff.id, peerId: deviceId, peerName: handoff.workerName, machine: handoff.machine, status: handoff.status });
            json(res, 200, { ok: true });
          }
        } else json(res, 404, { error: `no route: ${method} ${path}` });
      } catch (error) { failure(res, error); }
      return true;
    }
    if (path !== "/api/mesh/link") return false;
    // The desktop owner only; the companion allowlist never forwards this.
    if (auth.kind !== "loopback" || req.headers["x-openmausbot-companion"] === "1") {
      json(res, 403, { error: "Only this desktop's owner can link it" });
      return true;
    }
    const view = () => ({ link: link.public(), status: state });
    if (method === "GET") { json(res, 200, view()); return true; }
    const body = method === "DELETE" ? {} : await readBody(req, 16_384);
    const scope = typeof body?.scope === "string" && body.scope.trim() ? body.scope.trim().slice(0, 400) : undefined;
    if (method === "POST") {
      try {
        const access = await pairDesktopCompanion({ endpoint: String(body?.link ?? ""), code: String(body?.code ?? ""), deviceName: `${hostName()} (Chibi tasks)`.slice(0, 60) });
        link.write({ version: 1, endpoint: access.endpoint, deviceId: access.deviceId, token: access.token, orchestratorName: access.serverName, linkedAt: Date.now(), enabled: true, scope: scope ?? DEFAULT_WORKER_SCOPE });
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        return true;
      }
      const saved = link.public()!;
      audit({ at: Date.now(), side: "worker", event: "linked", peerId: saved.deviceId, peerName: saved.orchestratorName, machine: hostName() });
      start();
    } else if (method === "PATCH") {
      if (!link.patch({ ...(typeof body?.enabled === "boolean" ? { enabled: body.enabled } : {}), ...(scope ? { scope } : {}) })) {
        json(res, 404, { error: "This desktop is not linked" });
        return true;
      }
      start();
    } else if (method === "DELETE") {
      const saved = link.public();
      link.clear();
      abort?.abort(); abort = null; state = { connected: false };
      if (saved) audit({ at: Date.now(), side: "worker", event: "unlinked", peerId: saved.deviceId, peerName: saved.orchestratorName, machine: hostName() });
    } else {
      json(res, 404, { error: `no route: ${method} ${path}` });
      return true;
    }
    json(res, 200, view());
    return true;
  }

  /** The orchestrator Chibi's linked_chibis tool (agents-call.ts). */
  async function internal(res: ServerResponse, method: string, sender: { id: string; name: string } | undefined, threadId: string, readInternalBody: () => Promise<Record<string, unknown> | undefined>): Promise<void> {
    if (!sender || deps.store.builtinChibi()?.id !== sender.id) return json(res, 403, { error: "Only Chibi hands tasks to linked desktops. Ask Chibi to do it." });
    if (method === "GET") {
      const desktops = linked.list();
      return json(res, 200, { desktops, note: desktops.length
        ? "Each linked desktop runs a task on its own Chibi, models and approval levels, and sends the result back."
        : "No linked desktop is online. On the other desktop, link it in Settings > Remote access > Take tasks from another desktop." });
    }
    const body = await readInternalBody();
    if (body?.action === "check") {
      const handoff = typeof body.handoff_id === "string" ? linked.get(body.handoff_id, sender.id) : undefined;
      return handoff ? json(res, 200, handoffView(handoff)) : json(res, 404, { error: "No such handoff from you" });
    }
    const parsed = sendHandoffSchema.safeParse({ desktop_id: body?.desktop_id, task: body?.task, request_key: body?.request_key });
    if (body?.action !== "send" || !parsed.success) return json(res, 400, { error: "Use action list, send (desktop_id from list, a task of at most 4000 characters, a request_key) or check (handoff_id)." });
    try {
      const handoff = linked.send({ workerId: parsed.data.desktop_id, task: parsed.data.task, requestKey: parsed.data.request_key, fromBotId: sender.id, fromThreadId: threadId });
      audit({ at: Date.now(), side: "orchestrator", event: "sent", handoffId: handoff.id, peerId: handoff.workerId, peerName: handoff.workerName, chibi: sender.name, machine: hostName() });
      json(res, 200, { ...handoffView(handoff), next: "Sent. Do other work, then call linked_chibis with action check and this handoff_id for the result." });
    } catch (error) { failure(res, error); }
  }

  return {
    route, internal, start,
    stop: () => { abort?.abort(); abort = null; },
    /** OMB_LINKED_CHIBIS for a turn's agents proxy: Chibi only. */
    agentsFlag: (botId: string) => (deps.store.builtinChibi()?.id === botId ? "1" : "0"),
  };
}
