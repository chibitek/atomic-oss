// How a spawned proxy learns its current turn token. Imported by proxy
// entries, so it must stay free of server state (node:fs only).
//
// An engine may keep a proxy process across turns (pooled ACP sessions, Atomic
// Engine), while the harness revokes each turn's token when the next begins.
// The harness therefore rewrites `<VAR>_FILE` every turn and the proxy reads it
// per request. `<VAR>` itself is the spawn-time token, used where no file
// exists (cloud boxes, external runtimes, tests, engines that respawn proxies).
import { readFileSync } from "node:fs";

export function turnTokenReader(env: NodeJS.ProcessEnv, tokenVar: string): () => string {
  const file = env[`${tokenVar}_FILE`];
  const fallback = env[tokenVar]?.trim() ?? "";
  if (!file) return () => fallback;
  return () => {
    try {
      return readFileSync(file, "utf8").trim() || fallback;
    } catch {
      return fallback;
    }
  };
}
