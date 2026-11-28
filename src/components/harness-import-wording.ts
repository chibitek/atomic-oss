// Which locale strings a harness import source shows: most wording is shared
// (Grok Bot's), a few keys name the source and have their own text.
import type { LocaleKey } from "@/locales";

export type SourceId = "hermes" | "grokbot" | "cli-skills";

/** Keys whose wording names the source: Hermes has its own. */
const HERMES_WORDING = new Set([
  "title", "desc", "pathLabel", "pathPlaceholder", "offInSource", "done.title", "memory.desc",
  "skillsOn.desc", "history.desc", "history.where", "done.merged",
]);

/** Keys whose wording names the source: skills from command-line tools have their own. */
const CLI_SKILLS_WORDING = new Set(["title", "desc", "pathLabel", "pathPlaceholder", "done.title", "skillsOn.desc"]);

/** The locale key for this source's wording of `key`. */
export function sourceKey(source: SourceId, key: string): LocaleKey {
  if (source === "hermes" && HERMES_WORDING.has(key)) return `hermesImport.${key}` as LocaleKey;
  if (source === "cli-skills" && CLI_SKILLS_WORDING.has(key)) return `cliSkillsImport.${key}` as LocaleKey;
  return `grokImport.${key}` as LocaleKey;
}
