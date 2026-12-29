import type { ModelCatalog } from "../contracts.ts";
import { type ClaudeCliVersion, versionAtLeast } from "./claude-cli-version.ts";

/** The first Claude Code that can run each model. An older CLI fails every turn on it. */
export const CLAUDE_MODEL_FLOORS: Readonly<Record<string, ClaudeCliVersion>> = {
  "claude-opus-5-6": [2, 1, 354],
  "claude-sonnet-5-6": [2, 1, 354],
};

/** The catalog without models the installed CLI is too old for, or whose support is not known yet. */
export function modelsForClaudeCli(catalog: ModelCatalog, version: ClaudeCliVersion | null): ModelCatalog {
  return {
    ...catalog,
    options: catalog.options.filter(({ id }) => {
      const floor = CLAUDE_MODEL_FLOORS[id];
      return !floor || (version !== null && versionAtLeast(version, floor));
    }),
  };
}
