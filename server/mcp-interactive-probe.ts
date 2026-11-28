// One browser-allowed probe per resolved connection. Bot MCP sessions remain
// independent: sharing those would misroute server-initiated requests.
import { createHash } from "node:crypto";
import type { McpServerSpec } from "./contracts.ts";
import { probeMcpServer, type McpProbeResult } from "./mcp-probe.ts";
import { MCP_SIGN_IN_TIMEOUT_MS } from "./mcp-remote-bridge.ts";

const cancelled = (): McpProbeResult => ({ ok: false, error: "Connection test was cancelled." });

function connectionKey(spec: McpServerSpec): string {
  // Include every resolved argument and credential value, never just the
  // display name/URL. Only a digest is retained as the map key, never logged.
  return createHash("sha256").update(JSON.stringify(spec, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
    }
    return value;
  })).digest("hex");
}

export function createInteractiveMcpProbe(probe = probeMcpServer) {
  const pending = new Map<string, { controller: AbortController; result: Promise<McpProbeResult>; callers: number }>();
  const run = (spec: McpServerSpec, signal?: AbortSignal): Promise<McpProbeResult> => {
    if (signal?.aborted) return Promise.resolve(cancelled());
    const key = connectionKey(spec);
    let entry = pending.get(key);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, result: Promise.resolve().then(() => probe(spec, MCP_SIGN_IN_TIMEOUT_MS, controller.signal)), callers: 0 };
      pending.set(key, entry);
      const current = entry;
      const clear = () => { if (pending.get(key) === current) pending.delete(key); };
      void current.result.then(clear, clear);
    }
    const current = entry;
    current.callers += 1;
    return new Promise((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener("abort", abort);
        current.callers -= 1;
        if (!current.callers && pending.get(key) === current) {
          pending.delete(key);
          current.controller.abort();
        }
        return true;
      };
      const abort = () => { if (release()) resolve(cancelled()); };
      signal?.addEventListener("abort", abort, { once: true });
      void current.result.then(
        (result) => { if (release()) resolve(result); },
        (error: unknown) => { if (release()) reject(error); },
      );
      if (signal?.aborted) abort();
    });
  };
  return Object.assign(run, { has: (spec: McpServerSpec) => pending.has(connectionKey(spec)) });
}
