// The harnesses a team can be imported from. Each adapter finds its data on
// this computer, reads it through its own allowlist into the neutral model
// (model.ts), and says where its conversations are. Conversion, preview and
// apply are shared.
import { appRules, checkBackupFolder, type FolderCheck } from "./apply.ts";
import { checkCliSkillsFolder, CLI_SKILLS_HISTORY, CLI_SKILLS_KIND, CLI_SKILLS_LABEL, detectCliSkills, readCliSkills } from "./cli-skills.ts";
import { convertHarness, type ConversionResult } from "./convert.ts";
import { readGrokBackup } from "./grokbot.ts";
import { checkHermesFolder, detectHermes, hermesRules, readHermesHome } from "./hermes.ts";
import { HERMES_HISTORY } from "./hermes-history.ts";
import { GROKBOT_HISTORY, type HistorySource } from "./history.ts";
import type { HarnessSource } from "./model.ts";
import type { ImportRules } from "./rules.ts";
import type { SecretReferencer } from "./secrets.ts";

/** A source found on this computer, e.g. Hermes with 18 profiles in ~/.hermes. */
export interface DetectedSource {
  root: string;
  /** Bots it would bring: Hermes profiles, Grok Bot agents. */
  bots: number;
  /** Skills it would bring, for sources that carry only skills. */
  skills?: number;
}

export interface HarnessSourceAdapter {
  id: string;
  label: string;
  /** Where this source lives on this computer, if anywhere. */
  detect(): DetectedSource[];
  /** A typed or picked folder, resolved to the source root. */
  checkFolder(input: unknown): FolderCheck;
  /** The source in the neutral model. `app` reads what only the in-app
   * import offers (built-in skills, delivery inventories). */
  read(root: string, options: { rules: ImportRules; app: boolean }): HarnessSource;
  rules(): ImportRules;
  /** Where its conversations live, for the opt-in history step. */
  history: HistorySource;
}

export const GROKBOT_ADAPTER: HarnessSourceAdapter = {
  id: "grokbot",
  label: "Grok Bot",
  detect: () => [],
  checkFolder: checkBackupFolder,
  read: (root, { rules, app }) => readGrokBackup(root, { rules, ...(app ? { vendorSkillFiles: true, handoffInventory: true } : {}) }),
  rules: appRules,
  history: GROKBOT_HISTORY,
};

export const HERMES_ADAPTER: HarnessSourceAdapter = {
  id: "hermes",
  label: "Hermes",
  detect: () => detectHermes().map((found) => ({ root: found.root, bots: found.profiles })),
  checkFolder: checkHermesFolder,
  read: (root, { app }) => readHermesHome(root, { vendorSkillFiles: app }),
  rules: hermesRules,
  history: HERMES_HISTORY,
};

/** Skills from Claude Code, Codex, Gemini CLI and Grok CLI on this computer.
 * They land on Chibi, who routes work to the bot that holds a skill. */
export const CLI_SKILLS_ADAPTER: HarnessSourceAdapter = {
  id: CLI_SKILLS_KIND,
  label: CLI_SKILLS_LABEL,
  detect: () => detectCliSkills().map((found) => ({ root: found.root, bots: 0, skills: found.skills })),
  checkFolder: checkCliSkillsFolder,
  read: (root) => readCliSkills(root),
  rules: hermesRules,
  history: CLI_SKILLS_HISTORY,
};

export const HARNESS_ADAPTERS: readonly HarnessSourceAdapter[] = [HERMES_ADAPTER, GROKBOT_ADAPTER, CLI_SKILLS_ADAPTER];

export const harnessAdapter = (id: string): HarnessSourceAdapter | undefined => HARNESS_ADAPTERS.find((adapter) => adapter.id === id);

/** The in-app conversion: credentials as references, disabled jobs and
 * skipped items offered unticked. */
export function convertSourceForApp(adapter: HarnessSourceAdapter, root: string, referencer?: SecretReferencer): ConversionResult {
  const rules = adapter.rules();
  return convertHarness(adapter.read(root, { rules, app: true }), {
    rules,
    includeDisabled: true,
    secrets: "reference",
    offerSkipped: true,
    ...(referencer ? { referencer } : {}),
  });
}
