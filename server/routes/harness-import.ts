// "Bring your AI team": preview a Hermes home or a Grok Bot fleet backup
// folder, then import the chosen bots, skills, routines and MCP servers.
//
//   GET  /api/harness-import/sources           sources found on this computer
//   POST /api/harness-import/:source/preview   { path, history? }
//   POST /api/harness-import/:source/apply     { path, selection: { bots, skills, routines, mcpServers?, engines?, history? } }
//
// `:source` is an adapter id (hermes, grokbot); the grokbot paths are the
// ones the first release used.
//
// Conversation history is opt-in: the preview opens the bots' conversation
// stores only when the body says `history: true`, and the apply imports it
// only when the selection does, after the bots themselves.
//
// Admin-scoped by default in server/request-auth.ts, like every route that
// creates bots. The backup is read through the importer's allowlisted reader
// on both calls; the client only sends a folder path and package keys. The
// preview carries names, counts and masked findings, never persona text or a
// credential. Everything imported starts paused or switched off.
import { convertSourceForApp, HARNESS_ADAPTERS, harnessAdapter } from "../harness-import/adapters.ts";
import {
  applyImport,
  buildPreview,
  parseSelection,
  SelectionMismatch,
  type HarnessApplyResult,
  type HarnessImportDeps,
} from "../harness-import/apply.ts";
import { applyHistory, previewHistory, type HistoryApplyResult } from "../harness-import/history.ts";
import { createSecretReferencer } from "../harness-import/secrets.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface HarnessImportRouteDeps extends HarnessImportDeps {
  /** Tell connected clients about bots this import created or changed. */
  announceBots(ids: string[]): unknown[];
}

const SOURCES = "/api/harness-import/sources";
const ACTION = /^\/api\/harness-import\/([a-z0-9-]+)\/(preview|apply)$/;

export function createHarnessImportRoutes(deps: HarnessImportRouteDeps): RouteHandler {
  let busy = false;
  return async ({ req, res, path, method, json, readBody }) => {
    if (path === SOURCES) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      res.setHeader("cache-control", "no-store");
      return json(res, 200, {
        sources: HARNESS_ADAPTERS.map((adapter) => ({ id: adapter.id, label: adapter.label, found: adapter.detect() })),
      });
    }
    const match = ACTION.exec(path);
    if (!match) return PASS;
    const adapter = harnessAdapter(match[1]!);
    if (!adapter) return json(res, 404, { error: "unknown import source" });
    const action = match[2] as "preview" | "apply";
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    res.setHeader("cache-control", "no-store");
    const body = await readBody(req);
    const folder = adapter.checkFolder(body?.path);
    if (!folder.ok) return json(res, 400, { error: folder.error, code: folder.code });

    // One referencer for the bots and their history, so a credential gets the
    // same ${ENV} name wherever it appears.
    const referencer = createSecretReferencer();
    const convert = () => {
      try {
        return { ok: true as const, result: convertSourceForApp(adapter, folder.root, referencer) };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : "The backup could not be read." };
      }
    };

    if (action === "preview") {
      const converted = convert();
      if (!converted.ok) return json(res, 400, { error: converted.error, code: "unreadable" });
      const preview = buildPreview(converted.result, folder.root, deps, await deps.engines());
      const history = previewHistory(folder.root, converted.result, deps, { referencer, requested: body?.history === true, source: adapter.history });
      return json(res, 200, { ...preview, history });
    }

    const parsed = parseSelection(body);
    if (!parsed.ok) return json(res, 400, { error: parsed.error, code: "bad_selection" });
    if (busy) return json(res, 409, { error: "An import is already running. Wait for it to finish." });
    busy = true;
    try {
      const converted = convert();
      if (!converted.ok) return json(res, 400, { error: converted.error, code: "unreadable" });
      let result: HarnessApplyResult;
      try {
        result = await applyImport(converted.result, parsed.selection, deps);
      } catch (error) {
        if (error instanceof SelectionMismatch) return json(res, 409, { error: error.message, code: "stale_selection" });
        throw error;
      }
      // History runs after the bots exist, so it lands on the ones just
      // imported too. A failure there leaves the bots in place and says so.
      let history: HistoryApplyResult | { error: string } | undefined;
      if (parsed.selection.history) {
        try {
          history = await applyHistory(folder.root, converted.result, deps, { referencer, source: adapter.history });
          mergeHistoryEnvVars(result, history);
        } catch (error) {
          history = { error: `Conversation history was not imported: ${error instanceof Error ? error.message : "it could not be read"}. Nothing from it was kept; try again.` };
        }
      }
      const touched = [...new Set([...result.touched.botIds, ...(history && "botIds" in history ? history.botIds : [])])];
      const bots = deps.announceBots(touched);
      const routines = deps.listRoutines().filter((routine) => result.touched.routineIds.includes(routine.id));
      return json(res, 201, { ...result, ...(history ? { history } : {}), bots, routines });
    } finally {
      busy = false;
    }
  };
}

/** A credential in a bot's history needs the same env var as any other. */
function mergeHistoryEnvVars(result: HarnessApplyResult, history: HistoryApplyResult) {
  const vars = result.needsAttention.envVars;
  for (const ref of history.secretRefs) {
    const usedBy = `${ref.bot} (conversation history)`;
    const entry = vars.find((candidate) => candidate.envVar === ref.envVar);
    if (!entry) vars.push({ envVar: ref.envVar, type: ref.type, usedBy: [usedBy] });
    else if (!entry.usedBy.includes(usedBy)) entry.usedBy.push(usedBy);
  }
  vars.sort((a, b) => a.envVar.localeCompare(b.envVar));
}
