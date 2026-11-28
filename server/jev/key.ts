// Where the TypeSafe (Jev) key comes from (docs/chibitek/engine-tiers.md,
// "Answer checks with Jev"). The process environment wins; otherwise the
// matching line of ~/.atomic/.env (Atomic Engine's file), written either as
// `KEY=value` or `export KEY="value"`. The key is sent only to TypeSafe (or
// the Vercel AI Gateway when that route is chosen): never stored in
// config.json, logged, or returned by an API.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const TYPESAFE_KEY_VARIABLE = "TYPESAFE_API_KEY";
export const GATEWAY_SWITCH_VARIABLE = "JEV_VIA_VERCEL_GATEWAY";
export const GATEWAY_KEY_VARIABLE = "AI_GATEWAY_API_KEY";

export const defaultEnvFile = (): string => join(homedir(), ".atomic", ".env");

/** One variable from `env`, else from `envFile`; undefined when neither has
 * a non-empty value. Names are matched exactly (letters, digits, `_`). */
export function readEnvKey(name: string, env: NodeJS.ProcessEnv = process.env, envFile: string = defaultEnvFile()): string | undefined {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return undefined;
  const fromEnv = env[name]?.trim();
  if (fromEnv) return fromEnv;
  let text: string;
  try {
    if (!existsSync(envFile)) return undefined;
    text = readFileSync(envFile, "utf8");
  } catch {
    return undefined;
  }
  const line = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*?)\\s*$`);
  for (const raw of text.split(/\r?\n/)) {
    const match = line.exec(raw);
    if (!match) continue;
    let value = match[1]!;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2]!;
    value = value.trim();
    return value || undefined;
  }
  return undefined;
}

/** How a Jev request is sent, with the one credential it needs. */
export type JevRoute =
  | { via: "typesafe"; key: string }
  | { via: "vercel-gateway"; key: string };

/** The route and key to use, or undefined when no key is set for it.
 * `JEV_VIA_VERCEL_GATEWAY=1` switches to the Vercel AI Gateway, which then
 * needs `AI_GATEWAY_API_KEY`; otherwise `TYPESAFE_API_KEY`. */
export function jevRoute(env: NodeJS.ProcessEnv = process.env, envFile: string = defaultEnvFile()): JevRoute | undefined {
  const gateway = readEnvKey(GATEWAY_SWITCH_VARIABLE, env, envFile);
  if (gateway === "1" || gateway?.toLowerCase() === "true") {
    const key = readEnvKey(GATEWAY_KEY_VARIABLE, env, envFile);
    return key ? { via: "vercel-gateway", key } : undefined;
  }
  const key = readEnvKey(TYPESAFE_KEY_VARIABLE, env, envFile);
  return key ? { via: "typesafe", key } : undefined;
}
