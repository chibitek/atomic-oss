// What a bot's codex app-server should not inherit from the person's own
// Codex setup (see codex-mcp-names.ts for the MCP half).
//
// Each Codex turn launches a fresh app-server, and at every start codex
// 0.154/0.155:
// - runs `git ls-remote` against each Git plugin marketplace in config.toml
//   (auto-upgrade) and loads those plugins' skills, hooks and servers;
// - lists every skill under ~/.agents/skills and $CODEX_HOME/skills in the
//   model's context: 25 KB on one desktop, on every model call of the bot.
// A bot gets Atomic's own skills (linked into its workspace, a project
// root codex still reads) and Codex's bundled system skills. The person's
// Codex setup comes back with `features.codexUserMcp`.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { codexHomeFor } from "./codex-mcp-names.ts";

/** SKILL.md files in the person's own skill roots. The bundled `.system`
 * skills stay. When the bot works in the home folder itself, ~/.agents/skills
 * is that project's root (where Atomic links the bot's skills) and stays. */
export function codexPersonalSkillFiles(env: Record<string, string | undefined>, cwd?: string): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const roots = [join(codexHomeFor(env, cwd), "skills")];
  if (!cwd || resolve(cwd) !== resolve(home)) roots.push(join(home, ".agents", "skills"));
  const files: string[] = [];
  for (const root of roots) {
    let names: string[];
    try {
      names = readdirSync(root).filter((name) => !name.startsWith(".")).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(root, name, "SKILL.md");
      if (existsSync(file)) files.push(file);
    }
  }
  return files;
}

/** `-c` overrides that keep plugins (and their marketplace `git ls-remote`
 * at every start) and the person's own skills out of a bot's app-server.
 * Skills are switched off by path, so a personal skill that shares a name
 * with a bundled one cannot take the bundled one with it. This replaces any
 * `skills.config` list in the person's config.toml for this child only. */
export function codexPersonalSetupOffArgs(env: Record<string, string | undefined>, cwd?: string): string[] {
  const skills = codexPersonalSkillFiles(env, cwd)
    .map((file) => `{ path = ${JSON.stringify(file)}, enabled = false }`);
  return [
    "-c", "features.plugins=false",
    ...(skills.length ? ["-c", `skills.config=[${skills.join(", ")}]`] : []),
  ];
}
