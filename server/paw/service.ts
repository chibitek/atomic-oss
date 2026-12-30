// PAW for one computer: creates ~/workspace/PAW, runs the setup interview,
// builds each turn's PAW context, syncs, notices locked-file edits and
// reports stale files. server/index.ts owns one instance and supplies the
// effects (the MDM template, fetching a template URL, filing Mochii tasks).
import { existsSync, mkdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import {
  fileQueued, scanDrift, scanProposals, ChangeRequestStore, type ChangeRequest, type FileTask,
} from "./change-requests.ts";
import { mergeView, pawSystemPrompt } from "./loader.ts";
import { PAW_MANIFEST_FILE, isLockedPath, safeRelative, serializeManifest, staleFiles, type PawManifest, type StaleFile } from "./manifest.ts";
import { syncPersonalLayer, type NexusMeState, type PawNexusClient } from "../editions/current.ts";
import { scanPersonalFiles, type PersonalScanCache } from "./personal-scan.ts";
import { chooseSource, migrateBrokenLocalDefault, pullLayers, type SyncResult } from "./sync.ts";
import { isPersonalSyncPath } from "./personal-paths.ts";
import { builtinTemplate, chooseTemplateName, emptyTemplate, parseTemplateJson, type PawTemplate } from "./templates.ts";
import {
  applyBuildPawInterview, assessPawFill, isPlaceholderText, needsBuildPawInterview, planBuildPawWrites, staleOrPlaceholderFiles,
  type BuildPawAnswers, type CommitOptions, type CommitResult, type PawFillState, type WritePlan,
} from "./fill.ts";
import {
  applyInterview, applyLocks, defaultPawRoot, ensureWorkspace, listFiles, pawExists, readManifest, readText, writeAboutMe, writeText,
  type InterviewAnswers,
} from "./workspace.ts";
import { CLI_TOOLS, renderPointer, writeCliPointer, type CliTool, type WritePointerResult } from "./wiring.ts";

/** The first few paths, for a status sentence. */
function sample(paths: readonly string[]): string {
  return paths.slice(0, 3).join(", ") + (paths.length > 3 ? ", ..." : "");
}

/** Milliseconds a write waits for more writes before it is sent to Nexus. */
export const PAW_WRITE_THROUGH_DELAY_MS = 2_000;

function readNexusMe(raw: object): NexusMeState {
  const out: NexusMeState = {};
  for (const [path, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as { version?: unknown; sha256?: unknown };
    if (typeof entry.version === "number" && typeof entry.sha256 === "string") out[path] = { version: entry.version, sha256: entry.sha256 };
  }
  return out;
}

export interface PawState {
  template?: string;
  departments: string[];
  interviewedAt?: number;
  lastSync?: { at: number; ok: boolean; message: string; source: string };
  /** What this computer last agreed with Nexus on for each me/ file. */
  nexusMe?: NexusMeState;
}

export interface PawStatus {
  enabled: boolean;
  root: string;
  exists: boolean;
  organization: string;
  template: string;
  interviewed: boolean;
  fillState: import("./fill.ts").PawFillState;
  departments: { id: string; name: string; joined: boolean }[];
  layers: { org: number; departments: number; me: number };
  lastSync: PawState["lastSync"] | null;
  syncSource: string;
  stale: number;
  pendingChanges: number;
  filedChanges: number;
}

/** One PAW layer as bot settings shows it: what the bot loads from it and
 * how fresh it is. No paths: people see names, not folders. */
export interface PawBotLayer {
  id: "org" | "department" | "me";
  /** The organization's name, the department names, or "" for the person. */
  names: string[];
  files: number;
  /** Newest file change in the layer (epoch ms), or null when it is empty. */
  updatedAt: number | null;
  /** Company layers are locked: changes go to their owner for approval. */
  locked: boolean;
}

export interface PawBotView {
  enabled: boolean;
  exists: boolean;
  organization: string;
  layers: PawBotLayer[];
  lastSync: PawState["lastSync"] | null;
  pendingChanges: number;
  filedChanges: number;
}

/** A locked file a person can suggest a change to. */
export interface PawSuggestable {
  path: string;
  layer: "org" | "department";
  name: string;
}

export interface PawServiceOptions {
  dataDir: string;
  home?: string;
  root?: string;
  enabled: () => boolean;
  person: () => { name: string; email: string };
  mdmTemplate?: () => string | null;
  /** Fetch an organization's template JSON (MDM PawTemplate URL). */
  fetchTemplate?: (url: string) => Promise<string | null>;
  /** Settings' sync folder, when set; overrides paw.yaml's. */
  localSource?: () => string | undefined;
  /** The Nexus connection, when there is one (PAW stored in Nexus). */
  nexus?: () => PawNexusClient | null;
}

export class PawService {
  readonly root: string;
  readonly store: ChangeRequestStore;
  private readonly options: PawServiceOptions;
  private readonly statePath: string;
  private state: PawState;

  constructor(options: PawServiceOptions) {
    this.options = options;
    this.root = options.root ?? defaultPawRoot(options.home ?? homedir());
    this.store = new ChangeRequestStore(options.dataDir);
    this.statePath = join(options.dataDir, "paw", "state.json");
    this.state = this.loadState();
  }

  enabled(): boolean {
    return this.options.enabled();
  }

  exists(): boolean {
    return pawExists(this.root);
  }

  manifest(): PawManifest {
    return readManifest(this.root);
  }

  departments(): string[] {
    return [...this.state.departments];
  }

  /** Create the workspace when it is missing. Atomic does this itself on
   * start: nobody is ever asked to pick a folder or build it by hand. */
  async ensure(options: { chibitek?: boolean } = {}): Promise<boolean> {
    if (!this.enabled() || this.exists()) return false;
    const template = await this.template(chooseTemplateName({ mdmTemplate: this.options.mdmTemplate?.() ?? null, chibitek: options.chibitek }));
    ensureWorkspace(this.root, template, { home: this.options.home, personEmail: this.options.person().email });
    this.saveState({ ...this.state, template: template.name });
    // the template's locked files are the starting synced copy
    for (const path of [...listFiles(this.root, "org"), ...listFiles(this.root, "departments")]) this.store.setBaseline(path, readText(this.root, path) ?? "");
    return true;
  }

  private async template(name: string): Promise<PawTemplate> {
    const builtin = builtinTemplate(name);
    if (builtin) return builtin;
    if (name.startsWith("https://") && this.options.fetchTemplate) {
      try {
        const source = await this.options.fetchTemplate(name);
        const parsed = source ? parseTemplateJson(name, source) : null;
        if (parsed) return parsed;
      } catch {
        // unreachable: the empty template, and the next start tries again
      }
    }
    return emptyTemplate();
  }

  /** The setup interview: write me/about-me.md and join the department.
   * A Chibitek answer on a workspace still on the empty template (no owner
   * yet) moves it to Chibitek's template; files already there are kept. */
  async interview(answers: InterviewAnswers, options: { chibitek?: boolean } = {}): Promise<PawStatus> {
    if (!this.exists()) await this.ensure(options);
    const current = this.manifest();
    if (options.chibitek && !current.owners.org && current.organization.template === "empty" && !this.options.mdmTemplate?.()) {
      const chibitek = builtinTemplate("chibitek")!;
      const starter = emptyTemplate().files;
      writeText(this.root, PAW_MANIFEST_FILE, serializeManifest(chibitek.manifest));
      // starter text Atomic wrote itself is replaced; anything edited is kept
      for (const [path, body] of Object.entries(starter)) {
        if (chibitek.files[path] !== undefined && readText(this.root, path) === body) writeText(this.root, path, chibitek.files[path]!);
      }
      ensureWorkspace(this.root, chibitek, { home: this.options.home, personEmail: this.options.person().email });
      for (const path of Object.keys(chibitek.files)) this.store.setBaseline(path, readText(this.root, path) ?? "");
      this.state = { ...this.state, template: "chibitek" };
    }
    // an About me already there (written by hand, or filled from Nexus) is kept
    const result = applyInterview(this.root, { ...answers, name: answers.name || this.options.person().name }, { personEmail: this.options.person().email, keepAboutMe: Boolean(this.aboutMe().trim()) && !isPlaceholderText(this.aboutMe()) });
    this.saveState({ ...this.state, departments: result.departments, interviewedAt: Date.now() });
    return this.status();
  }

  aboutMe(): string {
    return readText(this.root, "me/about-me.md") ?? "";
  }

  setAboutMe(body: string): void {
    if (!this.exists()) throw new Error("PAW is not set up yet");
    writeAboutMe(this.root, body);
  }

  /** Generates and writes this computer's thin CLAUDE.md/AGENTS.md pointer
   * for a raw CLI harness outside Atomic (Claude Code, Codex). Backs up any
   * file already there to a flat `.bak` first. */
  wireCliTool(id: CliTool["id"]): WritePointerResult {
    if (!this.exists()) throw new Error("PAW is not set up yet");
    const tool = CLI_TOOLS.find((candidate) => candidate.id === id);
    if (!tool) throw new Error(`Unknown CLI tool: ${id}`);
    const content = renderPointer(tool, this.root, this.manifest());
    return writeCliPointer(this.options.home ?? homedir(), tool, content);
  }

  setDepartments(ids: readonly string[]): void {
    const known = new Set(this.manifest().departments.map((department) => department.id));
    this.saveState({ ...this.state, departments: [...new Set(ids)].filter((id) => known.has(id)) });
  }

  /** missing / empty / sparse / ready for the build-paw interview. */
  fillState(): PawFillState {
    if (!this.enabled()) return "missing";
    return assessPawFill(this.root);
  }

  /** True when the build-paw skill should mount for a company bot turn. */
  needsInterview(): boolean {
    return this.enabled() && needsBuildPawInterview(this.root);
  }

  /** This turn's PAW section. "" when PAW is off or not on this computer.
   * Still returns interview guidance when the folder is missing or empty. */
  systemPrompt(input: { personalBot: boolean; request: string; readOnly?: boolean }): string {
    if (!this.enabled() || (input.readOnly && !this.exists())) return "";
    if (!this.exists()) {
      // nudge even before ensure(): the skill creates the tree
      return pawSystemPrompt(this.root, this.manifest(), {
        departments: this.state.departments,
        personalBot: input.personalBot,
        request: input.request,
        fillState: "missing",
      }).text;
    }
    const fillState = this.fillState();
    const followUps = input.personalBot ? [] : staleOrPlaceholderFiles(this.root);
    return pawSystemPrompt(this.root, this.manifest(), {
      departments: this.state.departments,
      personalBot: input.personalBot,
      request: input.request,
      readOnly: input.readOnly,
      fillState,
      followUps: fillState === "ready" ? followUps : followUps.slice(0, 12),
    }).text;
  }

  /** Draft the files a build-paw interview would write (no disk changes). */
  planInterview(answers: BuildPawAnswers): WritePlan {
    return planBuildPawWrites(this.root, answers);
  }

  /** Save interview files after confirm / confirmPolicies. */
  async commitInterview(answers: BuildPawAnswers, options: CommitOptions & { chibitek?: boolean }): Promise<{ plan: WritePlan; result: CommitResult; status: PawStatus }> {
    if (!this.exists()) await this.ensure({ chibitek: options.chibitek });
    const { plan, result } = applyBuildPawInterview(this.root, {
      ...answers,
      name: answers.name || this.options.person().name,
    }, {
      ...options,
      personEmail: options.personEmail ?? this.options.person().email,
      zoneLabel: options.zoneLabel ?? "America/New_York",
    });
    if (result.written.length) {
      const departments = [...this.state.departments];
      for (const path of result.written) {
        const match = /^departments\/([^/]+)\//.exec(path);
        if (match && !departments.includes(match[1]!)) departments.push(match[1]!);
      }
      this.saveState({ ...this.state, departments, interviewedAt: Date.now() });
    }
    return { plan, result, status: this.status() };
  }

  /** One sync at a time. A request while one runs waits for it and then runs
   * one more sync, so a write made mid-sync is not missed and rapid writes
   * never start overlapping syncs. */
  async sync(): Promise<SyncResult> {
    if (this.running) {
      this.rerun = true;
      await this.running.catch(() => undefined);
      return this.lastResult ?? this.sync();
    }
    const run = this.runSync();
    this.running = run;
    try {
      return await run;
    } finally {
      this.running = null;
      if (this.rerun) {
        this.rerun = false;
        void this.sync().catch((error: unknown) => console.warn(`[paw] sync: ${(error as Error).message}`));
      }
    }
  }

  private running: Promise<SyncResult> | null = null;
  private rerun = false;
  private lastResult: SyncResult | null = null;

  private async runSync(): Promise<SyncResult> {
    // existing paw.yaml files still on the old broken local default move to Nexus
    if (this.enabled() && this.exists()) {
      try {
        if (migrateBrokenLocalDefault(this.root, { localSource: this.options.localSource?.(), home: this.options.home })) {
          console.log("[paw] switched the old local sync default to Nexus");
        }
      } catch (error) {
        console.warn(`[paw] could not update paw.yaml: ${(error as Error).message}`);
      }
    }
    const manifest = this.manifest();
    const source = chooseSource(manifest, { localSource: this.options.localSource?.(), home: this.options.home, nexus: this.options.nexus });
    let result: SyncResult;
    if (!source) {
      result = { ok: false, source: "", written: 0, removed: 0, skippedSecrets: [], message: "No sync source is set. Your organization's files stay as they are." };
    } else {
      result = await pullLayers({ root: this.root, source, departments: this.state.departments, personEmail: this.options.person().email, store: this.store });
      // the pulled paw.yaml may carry the old broken local default again
      if (source.kind === "nexus" && migrateBrokenLocalDefault(this.root, { localSource: this.options.localSource?.(), home: this.options.home })) applyLocks(this.root, this.manifest(), this.options.person().email);
      if (source.kind === "nexus") result = { ...result, message: `${result.message} ${await this.syncPersonalWithNexus()}`.trim() };
    }
    this.saveState({ ...this.state, lastSync: { at: Date.now(), ok: result.ok, message: result.message, source: result.source } });
    this.lastResult = result;
    this.watchForWrites();
    return result;
  }

  /** Write-through: a change to the person's own files in PAW (made by a
   * bot, an editor or Atomic itself) is synced to Nexus shortly after,
   * debounced so a burst of writes becomes one sync. Only while Nexus is
   * the source. Started by the first sync once the folder exists. */
  private watchForWrites(): void {
    if (this.watcher || !this.enabled() || !this.exists() || this.manifest().sync.source !== "nexus") return;
    try {
      const watcher = watch(this.root, { recursive: true }, (_event, filename) => {
        const name = typeof filename === "string" ? filename.split("\\").join("/") : "";
        if (name && name !== PAW_MANIFEST_FILE && !isPersonalSyncPath(name)) return;
        this.scheduleWriteThrough();
      });
      watcher.on("error", (error) => console.warn(`[paw] watching PAW for changes stopped: ${(error as Error).message}`));
      watcher.unref?.();
      this.watcher = watcher;
    } catch (error) {
      // no watcher on this system: the regular sync still picks writes up
      console.warn(`[paw] could not watch PAW for changes: ${(error as Error).message}`);
    }
  }

  private watcher: FSWatcher | null = null;
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private onWriteThrough: (() => void) | null = null;

  private scheduleWriteThrough(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      if (this.onWriteThrough) this.onWriteThrough();
      else void this.sync().catch((error: unknown) => console.warn(`[paw] sync: ${(error as Error).message}`));
    }, PAW_WRITE_THROUGH_DELAY_MS);
    this.writeTimer.unref?.();
  }

  /** Startup sync plus write-through. `run` is the server's sync, which
   * also tells open windows when a sync worked. */
  startLiveSync(run: () => void): void {
    this.onWriteThrough = run;
    if (this.exists()) run();
  }

  /** Stop watching (tests, shutdown). */
  stopLiveSync(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = null;
  }

  private readonly personalScan: PersonalScanCache = new Map();

  /** Two-way sync of me/ with Nexus; returns one plain sentence for the status line. */
  private async syncPersonalWithNexus(): Promise<string> {
    const client = this.options.nexus?.();
    if (!client) return "Your own files were not synced: Nexus is not connected.";
    try {
      const done = await syncPersonalLayer({ root: this.root, client, local: await scanPersonalFiles(this.root, this.personalScan), known: this.state.nexusMe ?? {}, isPlaceholder: isPlaceholderText,
        onCheckpoint: (nexusMe) => this.saveState({ ...this.state, nexusMe }) });
      this.saveState({ ...this.state, nexusMe: done.known });
      const parts = [`Your own files: ${done.pushed} sent, ${done.pulled} received${done.removed ? `, ${done.removed} removed` : ""}.`];
      if (done.conflicts.length) parts.push(`${done.conflicts.length} changed in two places; both versions were kept.`);
      if (done.refused.length) parts.push(`${done.refused.length} not accepted by Nexus.`);
      if (done.skippedOversize.length) parts.push(`${done.skippedOversize.length} over 256 KB, kept only on this computer: ${sample(done.skippedOversize)}.`);
      if (done.skippedExcluded.length) parts.push(`${done.skippedExcluded.length} in repo checkouts or build output, not synced.`);
      return parts.join(" ");
    } catch (error) {
      return `Your own files were not synced: ${(error as Error).message}`;
    }
  }

  /** Files this person owns that need a review (Primary Bot pre-check). */
  staleForOwner(now = Date.now()): StaleFile[] {
    if (!this.enabled() || !this.exists()) return [];
    const email = this.options.person().email.trim().toLowerCase();
    if (!email) return [];
    const present = [...listFiles(this.root, "org"), ...listFiles(this.root, "departments")];
    return staleFiles(this.manifest(), present, now).filter((file) => file.owner.toLowerCase() === email);
  }

  /** Turn proposals and locked-file edits into change requests. */
  scan(now = Date.now()): ChangeRequest[] {
    if (!this.enabled() || !this.exists()) return [];
    const person = this.options.person();
    const context = {
      root: this.root, manifest: this.manifest(), store: this.store,
      person: person.email ? `${person.name || person.email} <${person.email}>` : person.name || "the person on this computer",
      personEmail: person.email, now,
    };
    const made = [...scanProposals(context), ...scanDrift(context)];
    applyLocks(this.root, context.manifest, person.email);
    return made;
  }

  fileQueued(fileTask: FileTask): Promise<{ filed: number; failed: number }> {
    return fileQueued(this.store, fileTask);
  }

  /** Cheap: no file listing (sent with every config update). */
  summary(): { enabled: boolean; exists: boolean; root: string; interviewed: boolean } {
    return { enabled: this.enabled(), exists: this.exists(), root: this.root, interviewed: Boolean(this.state.interviewedAt) };
  }

  status(): PawStatus {
    const exists = this.exists();
    const manifest = this.manifest();
    const joined = new Set(this.state.departments);
    const source = exists ? chooseSource(manifest, { localSource: this.options.localSource?.(), home: this.options.home, nexus: this.options.nexus }) : null;
    const requests = this.store.list();
    return {
      enabled: this.enabled(),
      root: this.root,
      exists,
      organization: manifest.organization.name,
      template: this.state.template ?? manifest.organization.template,
      interviewed: Boolean(this.state.interviewedAt),
      fillState: this.exists() ? assessPawFill(this.root) : "missing",
      departments: manifest.departments.map((department) => ({ ...department, joined: joined.has(department.id) })),
      layers: exists
        ? { org: listFiles(this.root, "org").length, departments: listFiles(this.root, "departments").length, me: listFiles(this.root, "me").filter((path) => !path.startsWith("me/personal/")).length }
        : { org: 0, departments: 0, me: 0 },
      lastSync: this.state.lastSync ?? null,
      syncSource: source ? source.describe() : "",
      stale: this.staleForOwner().length,
      pendingChanges: requests.filter((request) => request.status === "queued").length,
      filedChanges: requests.filter((request) => request.status === "filed").length,
    };
  }

  /** What one bot loads from PAW, layer by layer. The Private Bot loads
   * only the person's own layer (about me and personal notes). */
  botView(input: { personalBot: boolean }): PawBotView {
    const exists = this.enabled() && this.exists();
    const manifest = this.manifest();
    const requests = this.store.list();
    const base = {
      enabled: this.enabled(), exists, organization: manifest.organization.name,
      lastSync: this.state.lastSync ?? null,
      pendingChanges: requests.filter((request) => request.status === "queued").length,
      filedChanges: requests.filter((request) => request.status === "filed").length,
    };
    if (!exists) return { ...base, layers: [] };
    const view = mergeView(listFiles(this.root), manifest, { departments: this.state.departments, personalBot: input.personalBot });
    const layer = (id: PawBotLayer["id"], paths: string[], names: string[]): PawBotLayer => ({
      id, names, files: paths.length, updatedAt: this.newest(paths), locked: id !== "me",
    });
    const joined = manifest.departments.filter((department) => this.state.departments.includes(department.id)).map((department) => department.name);
    const me = layer("me", view.filter((entry) => (entry.layer === "me" || entry.layer === "personal") && !entry.path.startsWith("me/proposals/")).map((entry) => entry.path), []);
    if (input.personalBot) return { ...base, layers: [me] };
    return {
      ...base,
      layers: [
        layer("org", view.filter((entry) => entry.layer === "org").map((entry) => entry.path), manifest.organization.name ? [manifest.organization.name] : []),
        layer("department", view.filter((entry) => entry.layer === "department").map((entry) => entry.path), joined),
        me,
      ],
    };
  }

  private newest(paths: readonly string[]): number | null {
    let newest: number | null = null;
    for (const path of paths) {
      try {
        const at = statSync(join(this.root, ...path.split("/"))).mtimeMs;
        if (newest === null || at > newest) newest = at;
      } catch {
        // gone since the listing
      }
    }
    return newest === null ? null : Math.round(newest);
  }

  /** The locked files this person's bots load: what "Suggest a change" offers. */
  suggestable(): PawSuggestable[] {
    if (!this.enabled() || !this.exists()) return [];
    const view = mergeView(listFiles(this.root), this.manifest(), { departments: this.state.departments });
    return view
      .filter((entry): entry is { path: string; layer: "org" | "department" } => entry.layer === "org" || entry.layer === "department")
      .map((entry) => ({ path: entry.path, layer: entry.layer, name: entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.md$/, "").replace(/[-_]+/g, " ") }));
  }

  /** "Suggest a change" (docs/chibitek/paw.md, Suggestions and approval):
   * the file is not changed; a proposal is written to me/proposals/ and the
   * next change round files it to the owner as a PAW change request. */
  suggestChange(input: { path: string; why: string; text: string }): { ok: true; file: string } | { ok: false; error: string } {
    if (!this.enabled() || !this.exists()) return { ok: false, error: "PAW is not set up on this computer yet." };
    const path = input.path.trim();
    if (!safeRelative(path) || !isLockedPath(path) || !this.suggestable().some((entry) => entry.path === path)) {
      return { ok: false, error: "Pick one of your organization's or department's files." };
    }
    const text = input.text.replace(/\r\n?/g, "\n").trim();
    if (!text) return { ok: false, error: "Write the change you suggest." };
    const why = input.why.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
    const file = `me/proposals/person/${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
    writeText(this.root, file, `paw-change: ${path}\nwhy: ${why || "Suggested in Atomic"}\n\n${text.slice(0, 50_000)}\n`);
    return { ok: true, file };
  }

  private loadState(): PawState {
    try {
      const raw = JSON.parse(readFileSync(this.statePath, "utf8")) as Partial<PawState>;
      return {
        ...(typeof raw.template === "string" ? { template: raw.template } : {}),
        departments: Array.isArray(raw.departments) ? raw.departments.filter((item): item is string => typeof item === "string") : [],
        ...(typeof raw.interviewedAt === "number" ? { interviewedAt: raw.interviewedAt } : {}),
        ...(raw.lastSync && typeof raw.lastSync.at === "number" ? { lastSync: raw.lastSync } : {}),
        ...(raw.nexusMe && typeof raw.nexusMe === "object" && !Array.isArray(raw.nexusMe) ? { nexusMe: readNexusMe(raw.nexusMe) } : {}),
      };
    } catch {
      return { departments: [] };
    }
  }

  private saveState(next: PawState): void {
    this.state = next;
    try {
      if (!existsSync(dirname(this.statePath))) mkdirSync(dirname(this.statePath), { recursive: true });
      writeFileAtomic(this.statePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      console.warn(`[paw] could not save state: ${(error as Error).message}`);
    }
  }
}
